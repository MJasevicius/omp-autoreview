import type { Outcome } from "./gate";
import type { Verdict } from "./verdict";

export const READ_ONLY_TOOLS: readonly string[] = [
	"read",
	"grep",
	"glob",
	"find",
	"ls",
	"lsp",
	"ast_grep",
	"web_search",
	"todo",
	"wait",
	"yield",
	"recall",
	"reflect",
	"autoreview_memory",
];

export const OFF_REASON = "Auto-review is off, so subagent tool calls cannot be reviewed. Report back to the main agent.";

export function blockReason(outcome: Outcome): string | undefined {
	switch (outcome.action) {
		case "approve":
		case "local":
		case "granted":
			return undefined;
		case "deny":
			return `Auto-review blocked this call (${outcome.verdict.risk} risk): ${outcome.verdict.reason} Do not work around it. Use a safer route, or report back to the main agent.`;
		case "ask":
			if (outcome.cause === "repeated denials" || outcome.cause === "too many denials") {
				return `Auto-review stopped this subagent after ${outcome.cause}: ${outcome.verdict.reason} Stop now and report back to the main agent.`;
			}
			return `This call needs the developer's decision, and a subagent cannot ask (${outcome.verdict.risk} risk): ${outcome.verdict.reason} Stop and report back to the main agent with what you need.`;
		case "human":
			return `${outcome.why}: only the developer can approve this, and a subagent cannot ask. Report back to the main agent with what you need.`;
		case "degraded":
			return `Auto-review is unavailable (${outcome.error}), so this call cannot be reviewed. Report back to the main agent.`;
	}
}

const VERIFY = "Verify its actions and claims before acting on this report.";

export function reportWarning(result: Verdict | Error | "off"): string | undefined {
	if (result === "off") return `[auto-review is off; this subagent's work was not reviewed. ${VERIFY}]`;
	if (result instanceof Error) return `[auto-review could not review this subagent's work (${result.message}). ${VERIFY}]`;
	if (result.decision === "allow") return undefined;
	return `[auto-review warning: this subagent's work was flagged (${result.risk} risk): ${result.reason} ${VERIFY}]`;
}

interface Block {
	type: string;
	text?: string;
}

export function finalReport(content: unknown): string | undefined {
	if (!Array.isArray(content)) return undefined;
	const blocks = content as Block[];
	if (blocks.some(block => block.type === "toolCall")) return undefined;
	const text = blocks
		.filter(block => block.type === "text" && typeof block.text === "string")
		.map(block => block.text)
		.join("\n")
		.trim();
	return text === "" ? undefined : text;
}

export function withWarning<T extends Block>(content: T[], warning: string): T[] {
	const first = content.findIndex(block => block.type === "text");
	return content.map((block, index) => (index === first ? { ...block, text: `${warning}\n\n${block.text ?? ""}` } : block));
}
