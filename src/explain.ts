import type { Config } from "./config";
import type { AskCause, Outcome } from "./gate";
import { clip } from "./transcript";

const WHY_CHARS = 300;
const DESCRIPTION_CHARS = 200;

type Limits = Pick<Config, "strictness" | "maxConsecutiveDenials" | "maxTotalDenials">;

function askWhy(cause: AskCause, limits: Limits): string {
	const reasons: Record<AskCause, string> = {
		classifier: "the reviewer wants you to decide",
		strictness: `the reviewer allowed it, but it is over the ${limits.strictness} limit`,
		"repeated denials": `${limits.maxConsecutiveDenials} denials in a row; you decide this one`,
		"too many denials": `${limits.maxTotalDenials} denials this session; you decide this one`,
	};
	return reasons[cause];
}

export function whyItAsks(outcome: Outcome, limits: Limits): string | undefined {
	switch (outcome.action) {
		case "human":
			return outcome.why;
		case "degraded":
			return `auto-review is unavailable: ${outcome.error}`;
		case "ask":
			return askWhy(outcome.cause, limits);
		default:
			return undefined;
	}
}

export function explanationLines(toolName: string, outcome: Outcome, limits: Limits, description: string | undefined): string[] {
	const why = whyItAsks(outcome, limits);
	if (!why) return [];
	const lines = [`auto-review: ${toolName} needs your decision`, `Why: ${clip(why, WHY_CHARS)}`];
	if (outcome.action === "ask") {
		const { risk, authorization, reason } = outcome.verdict;
		lines.push(`Reviewer: ${risk} risk, ${authorization} authorization. ${clip(reason, WHY_CHARS)}`);
	}
	if (description) lines.push(`Agent's description, written by the agent: "${clip(description, DESCRIPTION_CHARS)}". Go by the call shown in the dialog.`);
	return lines;
}
