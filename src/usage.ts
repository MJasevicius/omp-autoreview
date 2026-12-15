import { existsSync, readFileSync } from "node:fs";

export interface ReviewUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export interface UsageTotals extends ReviewUsage {
	reviews: number;
}

export interface UsageReport {
	session: UsageTotals;
	byModel: Map<string, UsageTotals>;
}

export interface ReplyUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	tokensMissing?: boolean;
	cost: { total: number };
}

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "cost"] as const;

export function fromReply(usage: ReplyUsage): ReviewUsage | undefined {
	if (usage.tokensMissing) return undefined;
	return { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cost: usage.cost.total };
}

export function sumUsage(a: ReviewUsage, b: ReviewUsage): ReviewUsage {
	return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, cost: a.cost + b.cost };
}

function emptyTotals(): UsageTotals {
	return { reviews: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function addTo(totals: UsageTotals, usage: ReviewUsage): void {
	totals.reviews += 1;
	for (const field of FIELDS) totals[field] += usage[field];
}

function isUsage(value: unknown): value is ReviewUsage {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return FIELDS.every(field => typeof record[field] === "number" && Number.isFinite(record[field]));
}

function parseLine(line: string): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(line);
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

export function tallyUsage(lines: Iterable<string>, sessionId: string): UsageReport {
	const report: UsageReport = { session: emptyTotals(), byModel: new Map() };
	for (const line of lines) {
		const record = line.trim() ? parseLine(line) : undefined;
		if (!record || typeof record.model !== "string" || !isUsage(record.usage)) continue;
		let totals = report.byModel.get(record.model);
		if (!totals) {
			totals = emptyTotals();
			report.byModel.set(record.model, totals);
		}
		addTo(totals, record.usage);
		if (record.sessionId === sessionId) addTo(report.session, record.usage);
	}
	return report;
}

export function loadUsageReport(auditPath: string, sessionId: string): UsageReport {
	if (!existsSync(auditPath)) return tallyUsage([], sessionId);
	return tallyUsage(readFileSync(auditPath, "utf8").split("\n"), sessionId);
}

export function formatTokens(count: number): string {
	if (count < 1_000) return String(count);
	if (count < 1_000_000) return `${(count / 1_000).toFixed(1)}k`;
	return `${(count / 1_000_000).toFixed(2)}M`;
}

function describe(label: string, totals: UsageTotals): string {
	return `${label}: ${totals.reviews} reviews · ${formatTokens(totals.input)} in · ${formatTokens(totals.output)} out · ${formatTokens(totals.cacheRead)} cache read · ${formatTokens(totals.cacheWrite)} cache write · ≈$${totals.cost.toFixed(2)}`;
}

export function formatUsageReport(report: UsageReport): string {
	const models = [...report.byModel.entries()].sort((a, b) => b[1].reviews - a[1].reviews);
	const all = emptyTotals();
	for (const [, totals] of models) {
		all.reviews += totals.reviews;
		for (const field of FIELDS) all[field] += totals[field];
	}
	if (all.reviews === 0) return "auto-review classifier usage: no reviews logged yet";
	const lines = ["auto-review classifier usage", describe("This session", report.session), describe("All logged", all)];
	for (const [model, totals] of models) lines.push(describe(`  ${model}`, totals));
	return lines.join("\n");
}
