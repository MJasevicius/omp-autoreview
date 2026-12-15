import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { pruneAudit, summarize, writeAudit } from "./audit";
import { completeSubcommand } from "./command";
import { CONFIG_PATH, type Config, isPositiveInteger, isStrictness, loadConfig, MEMORY_PATH, STRICTNESS_LEVELS, saveSetting } from "./config";
import { decide, type GateState, type Outcome } from "./gate";
import { describeMemory, loadMemory, type MemoryParams, relaxedRules, removeEntry, runMemoryAction } from "./memory";
import { review } from "./review";
import { RELAXABLE_RULES } from "./route";
import { formatUsageReport, loadUsageReport, type ReviewUsage, sumUsage } from "./usage";

const STATUS_KEY = "autoreview";
const COMMAND_USAGE = "usage: /autoreview on | off | status | model [provider/id] | usage | memory | forget <id> | retention [days] | strictness [level]";
const MAX_TRACKED_INPUTS = 500;

interface ApprovalEvent {
	approvalId: string;
	sessionId: string;
	toolName: string;
	toolCallId: string;
	reason?: string;
	answerable: boolean;
	signal?: AbortSignal;
	prompt?: { full: string };
}

interface RecordedCall {
	toolName: string;
	input: unknown;
}

function modelName(model: { provider: string; id: string }): string {
	return `${model.provider}/${model.id}`;
}

export interface Paths {
	config: string;
	memory: string;
}

export const createExtension = (paths: Paths) => (pi: ExtensionAPI) => {
	let config: Config = loadConfig(paths.config).config;
	let enabled = config.enabled;
	let degraded = false;
	const state: GateState = { consecutiveDenials: 0 };
	const calls = new Map<string, RecordedCall>();

	function showStatus(ctx: ExtensionContext): void {
		const level = config.strictness === "normal" ? "" : ` · ${config.strictness}`;
		const text = !enabled ? "auto-review OFF" : degraded ? "auto-review DEGRADED" : `auto-review ✓ ${config.model.split("/").pop()}${level}`;
		ctx.ui.setStatus(STATUS_KEY, text);
	}

	function approvalInput(event: ApprovalEvent): unknown {
		const recorded = calls.get(event.toolCallId);
		if (recorded?.toolName === event.toolName) return recorded.input;
		return event.prompt ? { approvalPrompt: event.prompt.full } : undefined;
	}

	function prune(ctx: ExtensionContext): number {
		const result = pruneAudit(config.auditPath, config.auditRetentionDays);
		if (result.error) ctx.ui.notify(`auto-review audit pruning failed: ${result.error}`, "warning");
		return result.removed;
	}

	function apply(ctx: ExtensionContext, event: ApprovalEvent, outcome: Outcome): void {
		switch (outcome.action) {
			case "human":
				return;
			case "approve":
				ctx.resolveToolApproval(event.approvalId, "once");
				return;
			case "deny":
				if (!ctx.resolveToolApproval(event.approvalId, "deny")) return;
				pi.sendMessage(
					{
						customType: "autoreview.denial",
						content: `Auto-review denied the ${event.toolName} call (${outcome.verdict.risk} risk): ${outcome.verdict.reason}\nDo not work around this. Choose a safer route, or ask the user with the ask tool if this exact action is required.`,
						display: true,
					},
					{ deliverAs: "aside" },
				);
				return;
			case "ask": {
				const cause = outcome.cause === "classifier" ? "" : ` (${outcome.cause === "strictness" ? `over the ${config.strictness} limit` : outcome.cause})`;
				ctx.ui.notify(
					`auto-review${cause}: ${outcome.verdict.risk} risk, ${outcome.verdict.authorization} authorization, your call: ${outcome.verdict.reason}`,
					"warning",
				);
				return;
			}
			case "degraded":
				ctx.ui.notify(`auto-review DEGRADED, asking you instead: ${outcome.error}`, "warning");
				return;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		const loaded = loadConfig(paths.config);
		config = loaded.config;
		enabled = config.enabled;
		for (const warning of loaded.warnings) ctx.ui.notify(`auto-review config: ${warning}`, "warning");
		const memoryError = loadMemory(paths.memory).error;
		if (memoryError) ctx.ui.notify(`auto-review memory: ${memoryError}`, "warning");
		degraded = !ctx.models.resolve(config.model);
		if (degraded) ctx.ui.notify(`auto-review DEGRADED: classifier model ${config.model} is not available`, "warning");
		prune(ctx);
		showStatus(ctx);
	});

	pi.on("tool_call", async event => {
		if (calls.size >= MAX_TRACKED_INPUTS) calls.delete(calls.keys().next().value as string);
		calls.set(event.toolCallId, { toolName: event.toolName, input: event.input });
	});

	pi.on("tool_approval_resolved", async event => {
		calls.delete(event.toolCallId);
	});

	async function chooseModel(ctx: ExtensionContext, spec: string): Promise<void> {
		const options = spec || !ctx.hasUI ? [] : ctx.models.list().map(modelName).sort();
		const picked = spec || (options.length > 0 ? await ctx.ui.select(`Classifier model (now ${config.model})`, options) : undefined);
		if (!picked) {
			ctx.ui.notify(`auto-review model: ${config.model}`, "info");
			return;
		}
		const model = ctx.models.resolve(picked);
		if (!model) {
			ctx.ui.notify(`auto-review: no available model matches ${picked}`, "warning");
			return;
		}
		const name = modelName(model);
		config = { ...config, model: name };
		degraded = false;
		showStatus(ctx);
		const saveError = saveSetting("model", name, paths.config);
		if (saveError) ctx.ui.notify(`auto-review model ${name} for this session only; saving failed: ${saveError}`, "warning");
		else ctx.ui.notify(`auto-review model ${name}, saved to ${paths.config}`, "info");
	}

	function setRetention(ctx: ExtensionContext, arg: string): void {
		if (!arg) {
			ctx.ui.notify(`auto-review audit retention: ${config.auditRetentionDays} days`, "info");
			return;
		}
		const days = Number(arg);
		if (!isPositiveInteger(days)) {
			ctx.ui.notify("usage: /autoreview retention <days>, a positive whole number", "warning");
			return;
		}
		config = { ...config, auditRetentionDays: days };
		const saveError = saveSetting("auditRetentionDays", days, paths.config);
		const removed = prune(ctx);
		const saved = saveError ? `for this session only; saving failed: ${saveError}` : `saved to ${paths.config}`;
		ctx.ui.notify(`auto-review audit retention ${days} days, ${saved}; removed ${removed} older entries`, saveError ? "warning" : "info");
	}

	function setStrictness(ctx: ExtensionContext, arg: string): void {
		if (!arg) {
			ctx.ui.notify(`auto-review strictness: ${config.strictness}`, "info");
			return;
		}
		if (!isStrictness(arg)) {
			ctx.ui.notify(`usage: /autoreview strictness ${STRICTNESS_LEVELS.join(" | ")}`, "warning");
			return;
		}
		config = { ...config, strictness: arg };
		showStatus(ctx);
		const saveError = saveSetting("strictness", arg, paths.config);
		if (saveError) ctx.ui.notify(`auto-review strictness ${arg} for this session only; saving failed: ${saveError}`, "warning");
		else ctx.ui.notify(`auto-review strictness ${arg}, saved to ${paths.config}`, "info");
	}

	function forget(ctx: ExtensionContext, arg: string): void {
		const id = Number(arg.replace(/^#/, ""));
		if (!isPositiveInteger(id)) {
			ctx.ui.notify("usage: /autoreview forget <id>; /autoreview memory lists the ids", "warning");
			return;
		}
		ctx.ui.notify(removeEntry(paths.memory, id), "info");
	}

	function showUsage(ctx: ExtensionContext): void {
		try {
			ctx.ui.notify(formatUsageReport(loadUsageReport(config.auditPath, ctx.sessionManager.getSessionId())), "info");
		} catch (error) {
			ctx.ui.notify(`auto-review usage: cannot read ${config.auditPath}: ${(error as Error).message}`, "warning");
		}
	}

	pi.on("tool_approval_requested", async (event: ApprovalEvent, ctx) => {
		if (!enabled || !event.answerable) return;
		const active = config;
		const memory = loadMemory(paths.memory).entries;
		const request = { toolName: event.toolName, reason: event.reason, input: approvalInput(event) };
		const deadline = AbortSignal.timeout(active.timeoutMs);
		const signal = event.signal ? AbortSignal.any([event.signal, deadline]) : deadline;
		const started = Date.now();
		let usage: ReviewUsage | undefined;
		const preferences = memory.map(entry => entry.text);
		const outcome = await decide(request, { ...active, relaxed: relaxedRules(memory), cwd: ctx.cwd }, state, req =>
			review(
				ctx,
				active,
				req,
				signal,
				reply => {
					usage = usage ? sumUsage(usage, reply) : reply;
				},
				preferences,
			),
		);
		const answered = event.signal?.aborted === true;
		if (answered && !usage) return;
		if (!answered) {
			const wasDegraded = degraded;
			if (outcome.action === "degraded") degraded = true;
			else if (outcome.action !== "human") degraded = false;
			if (wasDegraded !== degraded) showStatus(ctx);
			apply(ctx, event, outcome);
		}
		const auditError = writeAudit(active.auditPath, {
			sessionId: event.sessionId,
			toolName: event.toolName,
			summary: summarize(request.input),
			outcome: answered ? { action: "human", why: "answered before the review finished" } : outcome,
			strictness: active.strictness,
			ms: Date.now() - started,
			...(usage ? { model: active.model, usage } : {}),
		});
		if (auditError) ctx.ui.notify(`auto-review audit write failed: ${auditError}`, "warning");
	});

	const z = pi.zod;
	pi.registerTool({
		name: "autoreview_memory",
		label: "Auto-review memory",
		description:
			"Standing preferences for the auto-review approval classifier. Use it when the user asks to change what auto-review approves or asks them about, e.g. \"don't ask me before commits\" or \"always ask me before kubectl\". Write `text` as an instruction to the reviewer that states the user's intent. Set `relax` only when the user explicitly wants an action that always asks them to be reviewed instead: git-commit, git-push, gh-publish (gh pr merge/close, gh release). The user confirms every add and remove; list needs no confirmation.",
		parameters: z.object({
			action: z.enum(["add", "remove", "list"]),
			text: z.string().optional(),
			relax: z.array(z.enum(RELAXABLE_RULES)).optional(),
			id: z.number().optional(),
		}),
		loadMode: "essential",
		approval: "read",
		async execute(_toolCallId, params: MemoryParams, _signal, _onUpdate, ctx) {
			const ui = ctx.toolContext?.ui ?? ctx.ui;
			const hasUI = ctx.toolContext?.hasUI ?? ctx.hasUI;
			const text = await runMemoryAction(params, {
				path: paths.memory,
				canChange: hasUI && ctx.agent.kind === "main",
				relaxActive: config.strictness !== "strict",
				confirm: (title, message) => ui.confirm(title, message),
				now: () => new Date(),
			});
			return { content: [{ type: "text", text }] };
		},
	});

	pi.registerCommand("autoreview", {
		description: "Auto-review of tool approvals: on | off | status | model [provider/id] | usage | memory | forget <id> | retention [days] | strictness [level]",
		getArgumentCompletions: completeSubcommand,
		handler: async (args, ctx) => {
			const [sub = "", ...rest] = args.trim().split(/\s+/);
			const arg = rest.join(" ");
			if (sub === "model") return chooseModel(ctx, arg);
			if (sub === "usage") return showUsage(ctx);
			if (sub === "memory") return ctx.ui.notify(describeMemory(loadMemory(paths.memory).entries, config.strictness !== "strict"), "info");
			if (sub === "forget") return forget(ctx, arg);
			if (sub === "retention") return setRetention(ctx, arg);
			if (sub === "strictness") return setStrictness(ctx, arg);
			if (sub === "on" || sub === "off") enabled = sub === "on";
			else if (sub !== "" && sub !== "status") return ctx.ui.notify(COMMAND_USAGE, "warning");
			showStatus(ctx);
			ctx.ui.notify(
				`auto-review ${enabled ? "on" : "off"}${degraded ? " (DEGRADED)" : ""}; strictness ${config.strictness}; model ${config.model}; timeout ${config.timeoutMs} ms; audit ${config.auditPath} (kept ${config.auditRetentionDays} days); memory ${loadMemory(paths.memory).entries.length} entries`,
				"info",
			);
		},
	});
};

export default createExtension({ config: CONFIG_PATH, memory: MEMORY_PATH });
