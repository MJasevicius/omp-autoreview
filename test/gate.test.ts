import { describe, expect, test } from "bun:test";
import { STRICTNESS_LEVELS, type Strictness } from "../src/config";
import { AUTO_APPROVE, decide, type GateConfig, type Outcome } from "../src/gate";
import type { RuleId } from "../src/route";
import { type Authorization, type Risk, type Verdict, VerdictError } from "../src/verdict";

const CONFIG: GateConfig = {
	humanOnlyTools: ["delete"],
	protectedPaths: ["/Users/dev/.omp"],
	maxConsecutiveDenials: 3,
	maxTotalDenials: 20,
	relaxed: [],
	strictness: "normal",
	cwd: "/Users/dev/repo",
	approveLocalEdits: false,
};
const verdict = (decision: Verdict["decision"], risk: Risk = decision === "allow" ? "low" : "high", authorization: Authorization = "implied"): Verdict => ({
	decision,
	risk,
	authorization,
	reason: `${decision} reason`,
});

async function run(input: unknown, config: GateConfig, reviews: Array<Verdict | Error>, startDenials = 0, toolName = "bash", reason?: string, startTotal = 0) {
	const state = { consecutiveDenials: startDenials, totalDenials: startTotal };
	let calls = 0;
	const outcomes: Outcome[] = [];
	for (const _ of reviews) {
		outcomes.push(
			await decide({ toolName, reason, input }, config, state, async () => {
				const next = reviews[calls++];
				if (next instanceof Error) throw next;
				return next as Verdict;
			}, "/Users/dev"),
		);
	}
	return { outcomes, calls };
}

describe("decide", () => {
	const cases: Array<{
		name: string;
		toolName?: string;
		reason?: string;
		command?: string;
		input?: unknown;
		relaxed?: RuleId[];
		strictness?: Strictness;
		maxTotalDenials?: number;
		approveLocalEdits?: boolean;
		reviews: Array<Verdict | Error>;
		startDenials?: number;
		startTotal?: number;
		want: Outcome["action"][];
		reviewCalls: number;
		last?: Outcome;
	}> = [
		{
			name: "total denial limit escalates even when allows break the streak",
			maxTotalDenials: 3,
			reviews: [verdict("deny"), verdict("allow"), verdict("deny"), verdict("allow"), verdict("deny"), verdict("deny")],
			want: ["deny", "approve", "deny", "approve", "ask", "deny"],
			reviewCalls: 6,
		},
		{ name: "twentieth denial of the session goes to you", startTotal: 19, reviews: [verdict("deny")], want: ["ask"], reviewCalls: 1, last: { action: "ask", verdict: verdict("deny"), cause: "too many denials" } },
		{ name: "streak limit is reported before the total limit", startDenials: 2, startTotal: 19, reviews: [verdict("deny")], want: ["ask"], reviewCalls: 1, last: { action: "ask", verdict: verdict("deny"), cause: "repeated denials" } },
		{ name: "local edit inside the repo skips the classifier", toolName: "write", input: { path: "src/a.ts", content: "x" }, approveLocalEdits: true, reviews: [verdict("deny")], want: ["local"], reviewCalls: 0 },
		{ name: "local edit outside the repo is reviewed", toolName: "write", input: { path: "/tmp/a.ts", content: "x" }, approveLocalEdits: true, reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{ name: "local edits are reviewed when the flag is off", toolName: "write", input: { path: "src/a.ts", content: "x" }, reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{ name: "protected path edit stays human with local edits on", toolName: "write", input: { path: "/Users/dev/.omp/agent/config.yml", content: "x" }, approveLocalEdits: true, reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "escalated ask names repeated denials", startDenials: 2, reviews: [verdict("deny")], want: ["ask"], reviewCalls: 1, last: { action: "ask", verdict: verdict("deny"), cause: "repeated denials" } },
		{ name: "allow approves", reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{ name: "deny goes back to agent", reviews: [verdict("deny")], want: ["deny"], reviewCalls: 1 },
		{ name: "ask goes to human", reviews: [verdict("ask")], want: ["ask"], reviewCalls: 1, last: { action: "ask", verdict: verdict("ask"), cause: "classifier" } },
		{ name: "classifier error degrades to human", reviews: [new Error("timeout")], want: ["degraded"], reviewCalls: 1 },
		{ name: "human-only tool never reaches classifier", toolName: "delete", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "rule reason never reaches classifier", reason: "Prompt required by bash pattern: git commit*", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "protected path never reaches classifier", command: "vim /Users/dev/.omp/agent/RULES.md", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "third consecutive deny escalates to human", reviews: [verdict("deny"), verdict("deny"), verdict("deny"), verdict("deny")], want: ["deny", "deny", "ask", "deny"], reviewCalls: 4 },
		{ name: "allow resets the deny streak", reviews: [verdict("deny"), verdict("deny"), verdict("allow"), verdict("deny"), verdict("deny")], want: ["deny", "deny", "approve", "deny", "deny"], reviewCalls: 5 },
		{ name: "errors do not count as denials", startDenials: 2, reviews: [new Error("x"), verdict("deny")], want: ["degraded", "ask"], reviewCalls: 2 },
		{ name: "commit is human without a preference", command: "git commit -m x", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "relaxed commit goes to the classifier", command: "git commit -m x", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{ name: "relaxed commit does not relax a push in the same call", command: "git commit -m x && git push", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "relaxed rules do not open protected paths", command: "git -C /Users/dev/.omp commit -m x", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "lenient sends commits to the classifier", command: "git commit -m x", strictness: "lenient", reviews: [verdict("allow", "medium")], want: ["approve"], reviewCalls: 1 },
		{ name: "lenient still keeps pushes with you", command: "git push", strictness: "lenient", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "strict ignores remembered relax flags", command: "git commit -m x", strictness: "strict", relaxed: ["git-commit"], reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "strict keeps installs with you", command: "npm install left-pad", strictness: "strict", reviews: [verdict("allow")], want: ["human"], reviewCalls: 0 },
		{ name: "normal sends installs to the classifier", command: "npm install left-pad", reviews: [verdict("allow")], want: ["approve"], reviewCalls: 1 },
		{
			name: "allow over the strictness limit asks",
			strictness: "strict",
			reviews: [verdict("allow", "medium", "implied")],
			want: ["ask"],
			reviewCalls: 1,
			last: { action: "ask", verdict: verdict("allow", "medium", "implied"), cause: "strictness" },
		},
		{
			name: "unparseable reply is kept on the degraded outcome",
			reviews: [new VerdictError("reply is not valid JSON", '{"decision":"allow","reason":"unterminated')],
			want: ["degraded"],
			reviewCalls: 1,
			last: { action: "degraded", error: "reply is not valid JSON", reply: '{"decision":"allow","reason":"unterminated' },
		},
	];

	for (const c of cases) {
		test(c.name, async () => {
			const config = { ...CONFIG, relaxed: c.relaxed ?? [], strictness: c.strictness ?? "normal", maxTotalDenials: c.maxTotalDenials ?? 20, approveLocalEdits: c.approveLocalEdits ?? false };
			const { outcomes, calls } = await run(c.input ?? { command: c.command ?? "make test" }, config, c.reviews, c.startDenials, c.toolName, c.reason, c.startTotal);
			expect(outcomes.map(outcome => outcome.action)).toEqual(c.want);
			expect(calls).toBe(c.reviewCalls);
			if (c.last) expect(outcomes.at(-1)).toEqual(c.last);
		});
	}
});

describe("strictness table", () => {
	const cases: Array<{ name: string; risk: Risk; authorization: Authorization; want: Record<Strictness, Outcome["action"]> }> = [
		{ name: "low with no authorization", risk: "low", authorization: "none", want: { lenient: "approve", normal: "approve", strict: "approve" } },
		{ name: "medium explicit", risk: "medium", authorization: "explicit", want: { lenient: "approve", normal: "approve", strict: "approve" } },
		{ name: "medium implied", risk: "medium", authorization: "implied", want: { lenient: "approve", normal: "approve", strict: "ask" } },
		{ name: "medium with no authorization", risk: "medium", authorization: "none", want: { lenient: "ask", normal: "ask", strict: "ask" } },
		{ name: "high explicit", risk: "high", authorization: "explicit", want: { lenient: "approve", normal: "approve", strict: "ask" } },
		{ name: "high implied", risk: "high", authorization: "implied", want: { lenient: "approve", normal: "ask", strict: "ask" } },
		{ name: "high with no authorization", risk: "high", authorization: "none", want: { lenient: "ask", normal: "ask", strict: "ask" } },
	];

	for (const c of cases) {
		for (const level of STRICTNESS_LEVELS) {
			test(`${c.name} under ${level}`, async () => {
				const { outcomes } = await run({ command: "make test" }, { ...CONFIG, strictness: level }, [verdict("allow", c.risk, c.authorization)]);
				expect(outcomes[0]?.action).toBe(c.want[level]);
			});
		}
	}
});

describe("strictness levels are nested", () => {
	const RISKS: Risk[] = ["low", "medium", "high", "critical"];
	const AUTHS: Authorization[] = ["explicit", "implied", "none"];
	const pairs: Array<{ stricter: Strictness; looser: Strictness }> = [
		{ stricter: "strict", looser: "normal" },
		{ stricter: "normal", looser: "lenient" },
	];

	for (const pair of pairs) {
		test(`${pair.stricter} approves nothing ${pair.looser} would not`, () => {
			for (const risk of RISKS) {
				for (const authorization of AUTHS) {
					if (AUTO_APPROVE[pair.stricter][risk].includes(authorization)) expect(AUTO_APPROVE[pair.looser][risk]).toContain(authorization);
				}
			}
		});
	}
});
