import { describe, expect, test } from "bun:test";
import { formatTokens, formatUsageReport, fromReply, type ReviewUsage, tallyUsage, type UsageTotals } from "../src/usage";

const SONNET = "anthropic/claude-sonnet-5";
const HAIKU = "anthropic/claude-haiku-5-5";

function usage(input: number, output: number, cost: number): ReviewUsage {
	return { input, output, cacheRead: 0, cacheWrite: 0, cost };
}

function line(sessionId: string, model: string | undefined, used: ReviewUsage | undefined): string {
	return JSON.stringify({ ts: "2026-12-15T12:00:00.000Z", sessionId, toolName: "bash", outcome: { action: "approve" }, ms: 5, model, usage: used });
}

function totals(reviews: number, input: number, output: number, cost: number): UsageTotals {
	return { reviews, input, output, cacheRead: 0, cacheWrite: 0, cost };
}

describe("tallyUsage", () => {
	const cases: Array<{ name: string; lines: string[]; session: UsageTotals; byModel: Record<string, UsageTotals> }> = [
		{ name: "empty log", lines: [], session: totals(0, 0, 0, 0), byModel: {} },
		{
			name: "session totals only count the current session",
			lines: [line("s1", SONNET, usage(100, 10, 0.5)), line("s2", SONNET, usage(200, 20, 1)), line("s1", SONNET, usage(300, 30, 0.25))],
			session: totals(2, 400, 40, 0.75),
			byModel: { [SONNET]: totals(3, 600, 60, 1.75) },
		},
		{
			name: "models are tallied separately",
			lines: [line("s1", SONNET, usage(100, 10, 1)), line("s1", HAIKU, usage(50, 5, 0.25))],
			session: totals(2, 150, 15, 1.25),
			byModel: { [SONNET]: totals(1, 100, 10, 1), [HAIKU]: totals(1, 50, 5, 0.25) },
		},
		{
			name: "records without usage, corrupt and blank lines are skipped",
			lines: [line("s1", undefined, undefined), "{not json", "", "[1,2]", JSON.stringify({ sessionId: "s1", model: SONNET, usage: { input: "9" } }), line("s1", SONNET, usage(10, 1, 0.5))],
			session: totals(1, 10, 1, 0.5),
			byModel: { [SONNET]: totals(1, 10, 1, 0.5) },
		},
	];

	for (const c of cases) {
		test(c.name, () => {
			const report = tallyUsage(c.lines, "s1");
			expect(report.session).toEqual(c.session);
			expect(Object.fromEntries(report.byModel)).toEqual(c.byModel);
		});
	}
});

describe("fromReply", () => {
	const reply = { input: 120, output: 30, cacheRead: 400, cacheWrite: 50, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } };
	const cases: Array<{ name: string; reply: Parameters<typeof fromReply>[0]; want: ReviewUsage | undefined }> = [
		{ name: "copies token buckets and total cost", reply, want: { input: 120, output: 30, cacheRead: 400, cacheWrite: 50, cost: 0.3 } },
		{ name: "unknown counts are not recorded as zero", reply: { ...reply, tokensMissing: true }, want: undefined },
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(fromReply(c.reply)).toEqual(c.want);
		});
	}
});

describe("formatting", () => {
	const cases: Array<{ name: string; got: () => string; want: string }> = [
		{ name: "small counts stay exact", got: () => formatTokens(999), want: "999" },
		{ name: "thousands", got: () => formatTokens(48_250), want: "48.3k" },
		{ name: "millions", got: () => formatTokens(2_345_678), want: "2.35M" },
		{ name: "empty report", got: () => formatUsageReport(tallyUsage([], "s1")), want: "auto-review classifier usage: no reviews logged yet" },
		{
			name: "report lists session, total and models by review count",
			got: () => formatUsageReport(tallyUsage([line("s2", HAIKU, usage(50, 5, 0.25)), line("s1", SONNET, usage(1_500, 20, 1)), line("s2", SONNET, usage(500, 0, 0.5))], "s1")),
			want: [
				"auto-review classifier usage",
				"This session: 1 reviews · 1.5k in · 20 out · 0 cache read · 0 cache write · ≈$1.00",
				"All logged: 3 reviews · 2.0k in · 25 out · 0 cache read · 0 cache write · ≈$1.75",
				`  ${SONNET}: 2 reviews · 2.0k in · 20 out · 0 cache read · 0 cache write · ≈$1.50`,
				`  ${HAIKU}: 1 reviews · 50 in · 5 out · 0 cache read · 0 cache write · ≈$0.25`,
			].join("\n"),
		},
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(c.got()).toBe(c.want);
		});
	}
});
