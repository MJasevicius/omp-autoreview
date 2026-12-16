import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Strictness } from "./config";
import type { Outcome } from "./gate";
import type { ReviewUsage } from "./usage";

export interface AuditRecord {
	sessionId: string;
	agent?: string;
	toolName: string;
	summary: string;
	outcome: Outcome;
	strictness: Strictness;
	ms: number;
	model?: string;
	usage?: ReviewUsage;
}

export interface PruneResult {
	removed: number;
	error?: string;
}

const SUMMARY_CHARS = 200;
const DAY_MS = 86_400_000;
const FIRST_LINE_BYTES = 8_192;

export function summarize(input: unknown): string {
	const text = typeof input === "string" ? input : JSON.stringify(input ?? null);
	return text.length > SUMMARY_CHARS ? `${text.slice(0, SUMMARY_CHARS)}…` : text;
}

export function writeAudit(path: string, record: AuditRecord): string | undefined {
	try {
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`);
		return undefined;
	} catch (error) {
		return (error as Error).message;
	}
}

function timestamp(line: string): number | undefined {
	try {
		const value: unknown = JSON.parse(line);
		if (!value || typeof value !== "object" || !("ts" in value) || typeof value.ts !== "string") return undefined;
		const ms = Date.parse(value.ts);
		return Number.isNaN(ms) ? undefined : ms;
	} catch {
		return undefined;
	}
}

function firstLine(path: string): string {
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(FIRST_LINE_BYTES);
		const read = readSync(fd, buffer, 0, FIRST_LINE_BYTES, 0);
		return buffer.toString("utf8", 0, read).split("\n", 1)[0] ?? "";
	} finally {
		closeSync(fd);
	}
}

export function pruneAudit(path: string, retentionDays: number, now = Date.now()): PruneResult {
	try {
		if (!existsSync(path)) return { removed: 0 };
		const cutoff = now - retentionDays * DAY_MS;
		const oldest = timestamp(firstLine(path));
		if (oldest !== undefined && oldest >= cutoff) return { removed: 0 };
		const lines = readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "");
		const kept = lines.filter(line => (timestamp(line) ?? -Infinity) >= cutoff);
		if (kept.length === lines.length) return { removed: 0 };
		const temp = `${path}.${process.pid}.tmp`;
		writeFileSync(temp, kept.length > 0 ? `${kept.join("\n")}\n` : "");
		renameSync(temp, path);
		return { removed: lines.length - kept.length };
	} catch (error) {
		return { removed: 0, error: (error as Error).message };
	}
}
