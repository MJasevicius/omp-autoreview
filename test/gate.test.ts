import { describe, expect, test } from "bun:test";
import { decide, type GateConfig, type Outcome } from "../src/gate";
import type { RuleId } from "../src/route";
import { type Verdict, VerdictError } from "../src/verdict";

const CONFIG: GateConfig = { humanOnlyTools: ["delete"], protectedPaths: ["/Users/dev/.omp"], maxConsecutiveDenials: 3, relaxed: [] };
const verdict = (decision: Verdict["decision"]): Verdict => ({ decision, risk: decision === "allow" ? "low" : "high", reason: `${decision} reason` });

describe("decide", () => {
	const cases: Array<{ name: string; toolName: string; reason?: string; command?: string; relaxed?: RuleId[]; reviews: Array<Verdict | Error>; startDenials?: number; want: Outcome["action"][]; reviewCalls: number; last?: Outcome }> = [
		{ name: "escalated ask is marked", toolName: "bash", startDenials: 2, reviews: [verdict("deny")], want: ["ask"], reviewCalls: 1, last: { action: "ask", verdict: verdict("deny"), escalated: true } },
		{ name: "allow approves", toolName: "bash", reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{ name: "deny goes back to agent", toolName: "bash", reviews: [verdict("deny")], want: ["deny"], reviewCalls: 1 },
		{ name: "ask goes to human", toolName: "bash", reviews: [verdict("ask")], want: ["ask"], reviewCalls: 1 },
		{ name: "classifier error degrades to human", toolName: "bash", reviews: [new Error("timeout")], want: ["degraded"], reviewCalls: 1 },
		{ name: "human-only tool never reaches classifier", toolName: "delete", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "rule reason never reaches classifier", toolName: "bash", reason: "Prompt required by bash pattern: git commit*", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "protected path never reaches classifier", toolName: "bash", command: "vim /Users/dev/.omp/agent/RULES.md", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "third consecutive deny escalates to human", toolName: "bash", reviews: [verdict("deny"), verdict("deny"), verdict("deny"), verdict("deny")], want: ["deny", "deny", "ask", "deny"], reviewCalls: 4 },
		{ name: "allow resets the deny streak", toolName: "bash", reviews: [verdict("deny"), verdict("deny"), verdict("allow"), verdict("deny"), verdict("deny")], want: ["deny", "deny", "approve", "deny", "deny"], reviewCalls: 5 },
		{ name: "errors do not count as denials", toolName: "bash", startDenials: 2, reviews: [new Error("x"), verdict("deny")], want: ["degraded", "ask"], reviewCalls: 2 },
		{ name: "commit is human without a preference", toolName: "bash", command: "git commit -m x", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "relaxed commit goes to the classifier", toolName: "bash", command: "git commit -m x", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{ name: "relaxed commit does not relax a push in the same call", toolName: "bash", command: "git commit -m x && git push", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "relaxed rules do not open protected paths", toolName: "bash", command: "git -C /Users/dev/.omp commit -m x", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{
			name: "unparseable reply is kept on the degraded outcome",
			toolName: "bash",
			reviews: [new VerdictError("reply is not valid JSON", '{"decision":"allow","reason":"unterminated')],
			want: ["degraded"],
			reviewCalls: 1,
			last: { action: "degraded", error: "reply is not valid JSON", reply: '{"decision":"allow","reason":"unterminated' },
		},
	];

	for (const c of cases) {
		test(c.name, async () => {
			const state = { consecutiveDenials: c.startDenials ?? 0 };
			let calls = 0;
			const got: Outcome["action"][] = [];
			let last: Outcome | undefined;
			for (const _ of c.want) {
				const outcome = await decide({ toolName: c.toolName, reason: c.reason, input: { command: c.command ?? "make test" } }, { ...CONFIG, relaxed: c.relaxed ?? [] }, state, async () => {
					const next = c.reviews[calls++];
					if (next instanceof Error) throw next;
					return next as Verdict;
				}, "/Users/dev");
				got.push(outcome.action);
				last = outcome;
			}
			expect(got).toEqual(c.want);
			expect(calls).toBe(c.reviewCalls);
			if (c.last) expect(last).toEqual(c.last);
		});
	}
});
