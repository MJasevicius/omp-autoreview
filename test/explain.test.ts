import { describe, expect, test } from "bun:test";
import { explanationLines } from "../src/explain";
import type { Outcome } from "../src/gate";

const LIMITS = { strictness: "strict" as const, maxConsecutiveDenials: 3, maxTotalDenials: 20 };
const VERDICT = { decision: "allow" as const, risk: "medium" as const, authorization: "implied" as const, reason: "Edits a shared file." };

describe("explanationLines", () => {
	const cases: Array<{ name: string; outcome: Outcome; description?: string; want: string[] }> = [
		{
			name: "human route names the rule and the agent's labelled description",
			outcome: { action: "human", why: "human-only tool mcp__atlassian_editjiraissue" },
			description: "Adding rollout notes",
			want: [
				"auto-review: mcp__atlassian_editjiraissue needs your decision",
				"Why: human-only tool mcp__atlassian_editjiraissue",
				'Agent\'s description, written by the agent: "Adding rollout notes". Go by the call shown in the dialog.',
			],
		},
		{
			name: "strictness ask shows the limit and the reviewer",
			outcome: { action: "ask", verdict: VERDICT, cause: "strictness" },
			want: ["auto-review: mcp__atlassian_editjiraissue needs your decision", "Why: the reviewer allowed it, but it is over the strict limit", "Reviewer: medium risk, implied authorization. Edits a shared file."],
		},
		{
			name: "total denials name the session limit",
			outcome: { action: "ask", verdict: { ...VERDICT, decision: "deny" }, cause: "too many denials" },
			want: ["auto-review: mcp__atlassian_editjiraissue needs your decision", "Why: 20 denials this session; you decide this one", "Reviewer: medium risk, implied authorization. Edits a shared file."],
		},
		{
			name: "degraded names the error",
			outcome: { action: "degraded", error: "classifier timed out after 15000 ms" },
			want: ["auto-review: mcp__atlassian_editjiraissue needs your decision", "Why: auto-review is unavailable: classifier timed out after 15000 ms"],
		},
		{ name: "approvals need no explanation", outcome: { action: "approve", verdict: VERDICT }, want: [] },
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(explanationLines("mcp__atlassian_editjiraissue", c.outcome, LIMITS, c.description)).toEqual(c.want);
		});
	}
});
