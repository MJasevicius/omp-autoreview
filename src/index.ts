import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { summarize, writeAudit } from "./audit";
import { completeSubcommand } from "./command";
import { CONFIG_PATH, type Config, loadConfig, saveModel } from "./config";
import { decide, type GateState, type Outcome } from "./gate";
import { review } from "./review";
import { formatUsageReport, loadUsageReport, type ReviewUsage } from "./usage";

const STATUS_KEY = "autoreview";
const COMMAND_USAGE = "usage: /autoreview on | off | status | model [provider/id] | usage";
const MAX_TRACKED_INPUTS = 500;

interface ApprovalEvent {
	approvalId: string;
	sessionId: string;
	toolName: string;
	toolCallId: string;
	reason?: string;
	answerable: boolean;
	signal?: AbortSignal;
}

function modelName(model: { provider: string; id: string }): string {
	return `${model.provider}/${model.id}`;
}

export default function autoreview(pi: ExtensionAPI) {
	let config: Config = loadConfig().config;
	let enabled = true;
	let degraded = false;
	const state: GateState = { consecutiveDenials: 0 };
	const inputs = new Map<string, unknown>();

	function showStatus(ctx: ExtensionContext): void {
		const text = !enabled ? "auto-review OFF" : degraded ? "auto-review DEGRADED" : `auto-review ✓ ${config.model.split("/").pop()}`;
		ctx.ui.setStatus(STATUS_KEY, text);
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
			case "ask":
				ctx.ui.notify(
					`auto-review${outcome.escalated ? " (repeated denials)" : ""}: ${outcome.verdict.risk} risk, your call: ${outcome.verdict.reason}`,
					"warning",
				);
				return;
			case "degraded":
				ctx.ui.notify(`auto-review DEGRADED, asking you instead: ${outcome.error}`, "warning");
				return;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		const loaded = loadConfig();
		config = loaded.config;
		for (const warning of loaded.warnings) ctx.ui.notify(`auto-review config: ${warning}`, "warning");
		degraded = !ctx.models.resolve(config.model);
		if (degraded) ctx.ui.notify(`auto-review DEGRADED: classifier model ${config.model} is not available`, "warning");
		showStatus(ctx);
	});

	pi.on("tool_call", async event => {
		if (inputs.size >= MAX_TRACKED_INPUTS) inputs.delete(inputs.keys().next().value as string);
		inputs.set(event.toolCallId, event.input);
	});

	pi.on("tool_approval_resolved", async event => {
		inputs.delete(event.toolCallId);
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
		const saveError = saveModel(name);
		if (saveError) ctx.ui.notify(`auto-review model ${name} for this session only; saving failed: ${saveError}`, "warning");
		else ctx.ui.notify(`auto-review model ${name}, saved to ${CONFIG_PATH}`, "info");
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
		const request = { toolName: event.toolName, reason: event.reason, input: inputs.get(event.toolCallId) };
		const deadline = AbortSignal.timeout(active.timeoutMs);
		const signal = event.signal ? AbortSignal.any([event.signal, deadline]) : deadline;
		const started = Date.now();
		let usage: ReviewUsage | undefined;
		const outcome = await decide(request, active, state, req =>
			review(ctx, active, req, signal, reply => {
				usage = reply;
			}),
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
			ms: Date.now() - started,
			...(usage ? { model: active.model, usage } : {}),
		});
		if (auditError) ctx.ui.notify(`auto-review audit write failed: ${auditError}`, "warning");
	});

	pi.registerCommand("autoreview", {
		description: "Auto-review of tool approvals: on | off | status | model [provider/id] | usage",
		getArgumentCompletions: completeSubcommand,
		handler: async (args, ctx) => {
			const [sub = "", ...rest] = args.trim().split(/\s+/);
			if (sub === "model") return chooseModel(ctx, rest.join(" "));
			if (sub === "usage") return showUsage(ctx);
			if (sub === "on" || sub === "off") enabled = sub === "on";
			else if (sub !== "" && sub !== "status") return ctx.ui.notify(COMMAND_USAGE, "warning");
			showStatus(ctx);
			ctx.ui.notify(
				`auto-review ${enabled ? "on" : "off"}${degraded ? " (DEGRADED)" : ""}; model ${config.model}; timeout ${config.timeoutMs} ms; audit ${config.auditPath}`,
				"info",
			);
		},
	});
}
