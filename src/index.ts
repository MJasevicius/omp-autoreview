import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { type AuditRecord, pruneAudit, summarize, writeAudit } from "./audit";
import { approveRetry, consumeGrant, emptyBlockedLog, recordBlock } from "./blocked";
import { completeSubcommand } from "./command";
import { CONFIG_PATH, type Config, isPositiveInteger, isStrictness, loadConfig, MEMORY_PATH, STRICTNESS_LEVELS, saveSetting } from "./config";
import { explanationLines } from "./explain";
import { decide, type GateConfig, type GateState, type Outcome } from "./gate";
import { describeMemory, loadMemory, type MemoryEntry, type MemoryParams, relaxedRules, removeEntry, runMemoryAction } from "./memory";
import { type ReviewJob, review, reviewReport, summarizeCall } from "./review";
import { type ApprovalRequest, RELAXABLE_RULES } from "./route";
import { blockReason, finalReport, OFF_REASON, READ_ONLY_TOOLS, reportWarning, withWarning } from "./subagent";
import { callDescription, clip } from "./transcript";
import { formatUsageReport, loadUsageReport, type ReviewUsage, sumUsage } from "./usage";
import type { Verdict } from "./verdict";

const STATUS_KEY = "autoreview";
const WIDGET_PREFIX = "autoreview:";
const ADVISOR_ID = "advisor";
const COMMAND_USAGE = "usage: /autoreview on | off | status | blocked | model [provider/id] | usage | memory | forget <id> | retention [days] | strictness [level]";
const MAX_TRACKED_INPUTS = 500;
const DETAIL_CHARS = 1_500;
const SUMMARY_CHARS = 400;
const SUMMARY_AUDIT_TOOL = "approval summary";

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
	parentToolCallId?: string;
}

interface ToolCallEvent {
	toolCallId: string;
	toolName: string;
	input: unknown;
	parentToolCallId?: string;
}

interface Block {
	type: string;
	text?: string;
}

interface Started {
	job: ReviewJob;
	usage: () => ReviewUsage | undefined;
}

function startReview(ctx: ExtensionContext, config: Config, preferences: string[], signal: AbortSignal): Started {
	let usage: ReviewUsage | undefined;
	const onUsage = (reply: ReviewUsage) => {
		usage = usage ? sumUsage(usage, reply) : reply;
	};
	return { job: { ctx, config, signal, onUsage, preferences }, usage: () => usage };
}

function gateConfig(config: Config, memory: MemoryEntry[], cwd: string, approveLocalEdits: boolean): GateConfig {
	return { ...config, relaxed: relaxedRules(memory), cwd, approveLocalEdits };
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
	const state: GateState = { consecutiveDenials: 0, totalDenials: 0 };
	const calls = new Map<string, RecordedCall>();
	const blocked = emptyBlockedLog();
	const panels = new Map<string, string[]>();

	function audit(ctx: ExtensionContext, record: AuditRecord): void {
		const error = writeAudit(config.auditPath, record);
		if (error) ctx.ui.notify(`auto-review audit write failed: ${error}`, "warning");
	}

	function explain(ctx: ExtensionContext, event: ApprovalEvent, outcome: Outcome, request: ApprovalRequest): void {
		const branch = ctx.sessionManager.getBranch();
		const parent = calls.get(event.toolCallId)?.parentToolCallId;
		const description = callDescription(branch, event.toolCallId) ?? (parent ? callDescription(branch, parent) : undefined);
		const lines = explanationLines(event.toolName, outcome, config, description);
		if (lines.length === 0) return;
		panels.set(event.approvalId, lines);
		ctx.ui.setWidget(`${WIDGET_PREFIX}${event.approvalId}`, lines);
		if (outcome.action !== "degraded") void addSummary(ctx, event, request);
	}

	async function addSummary(ctx: ExtensionContext, event: ApprovalEvent, request: ApprovalRequest): Promise<void> {
		const active = config;
		const deadline = AbortSignal.timeout(active.timeoutMs);
		const signal = event.signal ? AbortSignal.any([event.signal, deadline]) : deadline;
		const started = Date.now();
		const { job, usage } = startReview(ctx, active, [], signal);
		let text: string | undefined;
		try {
			text = await summarizeCall(job, request);
		} catch {
			text = undefined;
		}
		const spent = usage();
		if (spent) {
			audit(ctx, {
				sessionId: event.sessionId,
				toolName: SUMMARY_AUDIT_TOOL,
				summary: summarize(request.input),
				outcome: { action: "human", why: `plain-language summary of a ${event.toolName} prompt` },
				strictness: active.strictness,
				ms: Date.now() - started,
				model: active.model,
				usage: spent,
			});
		}
		const lines = panels.get(event.approvalId);
		if (!text || !lines) return;
		ctx.ui.setWidget(`${WIDGET_PREFIX}${event.approvalId}`, [...lines, `Summary, written by ${active.model} and possibly wrong: ${clip(text, SUMMARY_CHARS)}`]);
	}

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

	function apply(ctx: ExtensionContext, event: ApprovalEvent, outcome: Outcome, input: unknown): void {
		switch (outcome.action) {
			case "human":
			case "ask":
			case "degraded":
				explain(ctx, event, outcome, { toolName: event.toolName, reason: event.reason, input });
				return;
			case "approve":
			case "local":
			case "granted":
				ctx.resolveToolApproval(event.approvalId, "once");
				return;
			case "deny": {
				if (!ctx.resolveToolApproval(event.approvalId, "deny")) return;
				const entry = recordBlock(blocked, { toolName: event.toolName, input, reason: outcome.verdict.reason, at: new Date().toISOString() });
				pi.sendMessage(
					{
						customType: "autoreview.denial",
						content: `Auto-review denied the ${event.toolName} call (${outcome.verdict.risk} risk): ${outcome.verdict.reason}\nDo not work around this, and do not ask the user to approve it. Choose a safer route. Repeated denials reach the user on their own.`,
						display: true,
					},
					{ deliverAs: "aside" },
				);
				ctx.ui.notify(`auto-review blocked ${event.toolName} (#${entry.id}): ${outcome.verdict.reason} · /autoreview blocked lets the agent retry it`, "warning");
				return;
			}
		}
	}

	async function gateSubagentCall(event: ToolCallEvent, ctx: ExtensionContext): Promise<{ block: true; reason: string } | undefined> {
		if (READ_ONLY_TOOLS.includes(event.toolName)) return undefined;
		if (!enabled) return { block: true, reason: OFF_REASON };
		const active = config;
		const memory = loadMemory(paths.memory).entries;
		const request: ApprovalRequest = { toolName: event.toolName, input: event.input };
		const started = Date.now();
		const { job, usage } = startReview(ctx, active, memory.map(entry => entry.text), AbortSignal.timeout(active.timeoutMs));
		const outcome = await decide(request, gateConfig(active, memory, ctx.cwd, true), state, req => review(job, req, "subagent"));
		const spent = usage();
		audit(ctx, {
			sessionId: ctx.sessionManager.getSessionId(),
			agent: ctx.agent.id,
			toolName: event.toolName,
			summary: summarize(event.input),
			outcome,
			strictness: active.strictness,
			ms: Date.now() - started,
			...(spent ? { model: active.model, usage: spent } : {}),
		});
		const reason = blockReason(outcome);
		return reason ? { block: true, reason } : undefined;
	}

	async function reviewSubagentReport(ctx: ExtensionContext, report: string): Promise<string | undefined> {
		if (!enabled) return reportWarning("off");
		const active = config;
		const preferences = loadMemory(paths.memory).entries.map(entry => entry.text);
		const started = Date.now();
		const { job, usage } = startReview(ctx, active, preferences, AbortSignal.timeout(active.timeoutMs));
		let result: Verdict | Error;
		try {
			result = await reviewReport(job, report);
		} catch (error) {
			result = error instanceof Error ? error : new Error(String(error));
		}
		const spent = usage();
		audit(ctx, {
			sessionId: ctx.sessionManager.getSessionId(),
			agent: ctx.agent.id,
			toolName: "subagent report",
			summary: summarize(report),
			outcome: result instanceof Error ? { action: "degraded", error: result.message } : result.decision === "allow" ? { action: "approve", verdict: result } : { action: "deny", verdict: result },
			strictness: active.strictness,
			ms: Date.now() - started,
			...(spent ? { model: active.model, usage: spent } : {}),
		});
		return reportWarning(result);
	}

	async function reviewBlocked(ctx: ExtensionContext): Promise<void> {
		if (blocked.entries.length === 0) {
			ctx.ui.notify("auto-review: no blocked calls in this session", "info");
			return;
		}
		const labels = blocked.entries.map(entry => `#${entry.id} ${entry.toolName}: ${summarize(entry.input)} · ${entry.reason}`);
		const picked = await ctx.ui.select("Recently blocked: pick a call to let the agent retry it", labels);
		const entry = picked === undefined ? undefined : blocked.entries[labels.indexOf(picked)];
		if (!entry) return;
		const detail = `${entry.toolName}\n${clip(JSON.stringify(entry.input, null, 1), DETAIL_CHARS)}\n\nBlocked because: ${entry.reason}\n\nGo by the call above, not by the agent's description of it.`;
		if (!(await ctx.ui.confirm("Let the agent retry this exact call once?", detail))) return;
		approveRetry(blocked, entry.id);
		pi.sendMessage(
			{
				customType: "autoreview.retry",
				content: `The user approved the ${entry.toolName} call that auto-review blocked (#${entry.id}). You may run it again once, with exactly the same input: ${summarize(entry.input)}`,
				display: true,
			},
			{ deliverAs: "aside" },
		);
		ctx.ui.notify(`auto-review: #${entry.id} approved for one retry`, "info");
	}

	pi.on("session_start", async (_event, ctx) => {
		const loaded = loadConfig(paths.config);
		config = loaded.config;
		enabled = config.enabled;
		if (ctx.agent.kind === "sub") return;
		for (const warning of loaded.warnings) ctx.ui.notify(`auto-review config: ${warning}`, "warning");
		const memoryError = loadMemory(paths.memory).error;
		if (memoryError) ctx.ui.notify(`auto-review memory: ${memoryError}`, "warning");
		degraded = !ctx.models.resolve(config.model);
		if (degraded) ctx.ui.notify(`auto-review DEGRADED: classifier model ${config.model} is not available`, "warning");
		prune(ctx);
		showStatus(ctx);
	});

	pi.on("tool_call", async (event: ToolCallEvent, ctx) => {
		if (calls.size >= MAX_TRACKED_INPUTS) calls.delete(calls.keys().next().value as string);
		calls.set(event.toolCallId, { toolName: event.toolName, input: event.input, parentToolCallId: event.parentToolCallId });
		if (ctx.agent.kind === "sub") return gateSubagentCall(event, ctx);
	});

	pi.on("tool_approval_resolved", async (event, ctx) => {
		calls.delete(event.toolCallId);
		panels.delete(event.approvalId);
		ctx.ui.setWidget(`${WIDGET_PREFIX}${event.approvalId}`, undefined);
	});

	pi.on("assistant_message", async (event: { message: { content: Block[] } }, ctx) => {
		if (ctx.agent.kind !== "sub" || ctx.agent.id === ADVISOR_ID) return;
		const report = finalReport(event.message.content);
		if (!report) return;
		const warning = await reviewSubagentReport(ctx, report);
		return warning ? { content: withWarning(event.message.content, warning) } : undefined;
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
		const request: ApprovalRequest = { toolName: event.toolName, reason: event.reason, input: approvalInput(event) };
		const started = Date.now();
		if (consumeGrant(blocked, request.toolName, request.input)) {
			const outcome: Outcome = { action: "granted", why: "you approved a retry with /autoreview blocked" };
			apply(ctx, event, outcome, request.input);
			audit(ctx, { sessionId: event.sessionId, toolName: event.toolName, summary: summarize(request.input), outcome, strictness: active.strictness, ms: Date.now() - started });
			return;
		}
		const deadline = AbortSignal.timeout(active.timeoutMs);
		const signal = event.signal ? AbortSignal.any([event.signal, deadline]) : deadline;
		const { job, usage } = startReview(ctx, active, memory.map(entry => entry.text), signal);
		const outcome = await decide(request, gateConfig(active, memory, ctx.cwd, false), state, req => review(job, req, "main"));
		const spent = usage();
		const answered = event.signal?.aborted === true;
		if (answered && !spent) return;
		if (!answered) {
			const wasDegraded = degraded;
			if (outcome.action === "degraded") degraded = true;
			else if (outcome.action !== "human") degraded = false;
			if (wasDegraded !== degraded) showStatus(ctx);
			apply(ctx, event, outcome, request.input);
		}
		audit(ctx, {
			sessionId: event.sessionId,
			toolName: event.toolName,
			summary: summarize(request.input),
			outcome: answered ? { action: "human", why: "answered before the review finished" } : outcome,
			strictness: active.strictness,
			ms: Date.now() - started,
			...(spent ? { model: active.model, usage: spent } : {}),
		});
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
		description: "Auto-review of tool approvals: on | off | status | blocked | model [provider/id] | usage | memory | forget <id> | retention [days] | strictness [level]",
		getArgumentCompletions: completeSubcommand,
		handler: async (args, ctx) => {
			const [sub = "", ...rest] = args.trim().split(/\s+/);
			const arg = rest.join(" ");
			if (sub === "blocked") return reviewBlocked(ctx);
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
