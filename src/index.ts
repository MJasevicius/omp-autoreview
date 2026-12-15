import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { summarize, writeAudit } from "./audit";
import { type Config, loadConfig } from "./config";
import { decide, type GateState, type Outcome } from "./gate";
import { review } from "./review";

const STATUS_KEY = "autoreview";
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

	pi.on("tool_approval_requested", async (event: ApprovalEvent, ctx) => {
		if (!enabled || !event.answerable) return;
		const request = { toolName: event.toolName, reason: event.reason, input: inputs.get(event.toolCallId) };
		const deadline = AbortSignal.timeout(config.timeoutMs);
		const signal = event.signal ? AbortSignal.any([event.signal, deadline]) : deadline;
		const started = Date.now();
		const outcome = await decide(request, config, state, req => review(ctx, config, req, signal));
		if (event.signal?.aborted) return;
		const wasDegraded = degraded;
		if (outcome.action === "degraded") degraded = true;
		else if (outcome.action !== "human") degraded = false;
		if (wasDegraded !== degraded) showStatus(ctx);
		apply(ctx, event, outcome);
		const auditError = writeAudit(config.auditPath, {
			sessionId: event.sessionId,
			toolName: event.toolName,
			summary: summarize(request.input),
			outcome,
			ms: Date.now() - started,
		});
		if (auditError) ctx.ui.notify(`auto-review audit write failed: ${auditError}`, "warning");
	});

	pi.registerCommand("autoreview", {
		description: "Auto-review of tool approvals: on | off | status",
		handler: async (args, ctx) => {
			const arg = args.trim();
			if (arg === "on" || arg === "off") enabled = arg === "on";
			else if (arg !== "" && arg !== "status") return ctx.ui.notify("usage: /autoreview on | off | status", "warning");
			showStatus(ctx);
			ctx.ui.notify(
				`auto-review ${enabled ? "on" : "off"}${degraded ? " (DEGRADED)" : ""}; model ${config.model}; timeout ${config.timeoutMs} ms; audit ${config.auditPath}`,
				"info",
			);
		},
	});
}
