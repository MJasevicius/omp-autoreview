import { describe, expect, test } from "bun:test";
import { parseVerdict, type Verdict, VerdictError } from "../src/verdict";

describe("parseVerdict", () => {
	const cases: Array<{ name: string; text: string; want?: Verdict; error?: string }> = [
		{ name: "plain allow", text: '{"decision":"allow","risk":"low","authorization":"implied","reason":"read-only"}', want: { decision: "allow", risk: "low", authorization: "implied", reason: "read-only" } },
		{ name: "fenced json with prose", text: 'Sure:\n```json\n{"decision":"deny","risk":"high","authorization":"implied","reason":" force push "}\n```', want: { decision: "deny", risk: "high", authorization: "implied", reason: "force push" } },
		{ name: "critical allow is downgraded to ask", text: '{"decision":"allow","risk":"critical","authorization":"explicit","reason":"drops table"}', want: { decision: "ask", risk: "critical", authorization: "explicit", reason: "drops table" } },
		{ name: "critical deny stays deny", text: '{"decision":"deny","risk":"critical","authorization":"explicit","reason":"exfil"}', want: { decision: "deny", risk: "critical", authorization: "explicit", reason: "exfil" } },
		{ name: "missing authorization", text: '{"decision":"allow","risk":"low","reason":"x"}', error: "invalid authorization" },
		{ name: "unknown authorization", text: '{"decision":"allow","risk":"low","authorization":"maybe","reason":"x"}', error: "invalid authorization" },
		{ name: "no json", text: "I think this is fine.", error: "no JSON object" },
		{ name: "broken json", text: '{"decision":"allow",', error: "no JSON object" },
		{ name: "invalid json between braces", text: "{decision: allow}", error: "not valid JSON" },
		{ name: "unknown decision", text: '{"decision":"maybe","risk":"low","authorization":"implied","reason":"x"}', error: "invalid decision" },
		{ name: "missing risk", text: '{"decision":"allow","reason":"x"}', error: "invalid risk" },
		{ name: "blank reason", text: '{"decision":"allow","risk":"low","authorization":"implied","reason":"   "}', error: "missing reason" },
		{ name: "array instead of object", text: "[1,2]", error: "no JSON object" },
		{
			name: "long reasons are capped",
			text: JSON.stringify({ decision: "deny", risk: "low", authorization: "none", reason: "x".repeat(2_000) }),
			want: { decision: "deny", risk: "low", authorization: "none", reason: "x".repeat(600) },
		},
	];

	for (const c of cases) {
		test(c.name, () => {
			if (c.error) expect(() => parseVerdict(c.text)).toThrow(c.error);
			else expect(parseVerdict(c.text)).toEqual(c.want as Verdict);
		});
	}
});

describe("VerdictError reply", () => {
	const cases: Array<{ name: string; text: string; reply: string }> = [
		{ name: "short reply is kept whole", text: '{"decision":"allow","reason":"x', reply: '{"decision":"allow","reason":"x' },
		{ name: "long reply is capped at 500 characters", text: `{"decision":"${"y".repeat(800)}`, reply: `{"decision":"${"y".repeat(800)}`.slice(0, 500) },
	];

	for (const c of cases) {
		test(c.name, () => {
			let caught: unknown;
			try {
				parseVerdict(c.text);
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(VerdictError);
			expect((caught as VerdictError).reply).toBe(c.reply);
		});
	}
});
