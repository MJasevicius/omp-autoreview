import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Outcome } from "./gate";
import type { ReviewUsage } from "./usage";

export interface AuditRecord {
	sessionId: string;
	toolName: string;
	summary: string;
	outcome: Outcome;
	ms: number;
	model?: string;
	usage?: ReviewUsage;
}

const SUMMARY_CHARS = 200;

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
