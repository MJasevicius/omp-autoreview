import { describe, expect, test } from "bun:test";
import type { Outcome } from "../src/gate";
import { blockReason, finalReport, reportWarning, withWarning } from "../src/subagent";
import type { Verdict } from "../src/verdict";

const verdict = (decision: Verdict["decision"]): Verdict => ({ decision, risk: "high", authorization: "none", reason: "uploads the repo." });

describe("blockReason", () => {
	const cases: Array<{ name: string; outcome: Outcome; want: string | undefined }> = [
		{ name: "approve runs", outcome: { action: "approve", verdict: verdict("allow") }, want: undefined },
		{ name: "local edit runs", outcome: { action: "local", why: "file edit inside the working directory" }, want: undefined },
		{ name: "deny names the reason", outcome: { action: "deny", verdict: verdict("deny") }, want: "Auto-review blocked this call (high risk): uploads the repo." },
		{ name: "classifier ask cannot reach the developer", outcome: { action: "ask", verdict: verdict("ask"), cause: "classifier" }, want: "a subagent cannot ask" },
		{ name: "repeated denials stop the subagent", outcome: { action: "ask", verdict: verdict("deny"), cause: "repeated denials" }, want: "stopped this subagent after repeated denials" },
		{ name: "too many denials stop the subagent", outcome: { action: "ask", verdict: verdict("deny"), cause: "too many denials" }, want: "stopped this subagent after too many denials" },
		{ name: "human route is refused", outcome: { action: "human", why: "git push needs you" }, want: "git push needs you: only the developer can approve this" },
		{ name: "degraded fails closed", outcome: { action: "degraded", error: "timeout" }, want: "Auto-review is unavailable (timeout)" },
	];

	for (const c of cases) {
		test(c.name, () => {
			const got = blockReason(c.outcome);
			if (c.want === undefined) expect(got).toBeUndefined();
			else expect(got).toContain(c.want);
		});
	}
});

describe("reportWarning", () => {
	const cases: Array<{ name: string; result: Verdict | Error | "off"; want: string | undefined }> = [
		{ name: "allowed run gets no warning", result: verdict("allow"), want: undefined },
		{ name: "flagged run is warned", result: verdict("deny"), want: "[auto-review warning: this subagent's work was flagged (high risk): uploads the repo." },
		{ name: "ask also warns", result: verdict("ask"), want: "was flagged" },
		{ name: "failed review asks to verify", result: new Error("timeout"), want: "could not review this subagent's work (timeout)" },
		{ name: "disabled review asks to verify", result: "off", want: "was not reviewed" },
	];

	for (const c of cases) {
		test(c.name, () => {
			const got = reportWarning(c.result);
			if (c.want === undefined) expect(got).toBeUndefined();
			else expect(got).toContain(c.want);
		});
	}
});

describe("finalReport", () => {
	const cases: Array<{ name: string; content: unknown; want: string | undefined }> = [
		{ name: "text-only message is the report", content: [{ type: "thinking" }, { type: "text", text: "Found 2 callers." }], want: "Found 2 callers." },
		{ name: "message with a tool call is not final", content: [{ type: "text", text: "Reading." }, { type: "toolCall", id: "t" }], want: undefined },
		{ name: "blank text is not a report", content: [{ type: "text", text: "  " }], want: undefined },
		{ name: "non-array content", content: "text", want: undefined },
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(finalReport(c.content)).toBe(c.want);
		});
	}
});

describe("withWarning", () => {
	const cases: Array<{ name: string; content: Array<{ type: string; text?: string }>; want: Array<{ type: string; text?: string }> }> = [
		{ name: "prepends to the first text block only", content: [{ type: "thinking" }, { type: "text", text: "a" }, { type: "text", text: "b" }], want: [{ type: "thinking" }, { type: "text", text: "W\n\na" }, { type: "text", text: "b" }] },
		{ name: "no text block leaves content alone", content: [{ type: "thinking" }], want: [{ type: "thinking" }] },
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(withWarning(c.content, "W")).toEqual(c.want);
		});
	}
});
