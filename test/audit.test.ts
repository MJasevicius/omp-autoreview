import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneAudit } from "../src/audit";

const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const line = (ts: string, tool = "bash") => JSON.stringify({ ts, sessionId: "s", toolName: tool, outcome: { action: "approve" } });
const OLD = line("2026-09-01T00:00:00.000Z", "old");
const EDGE = line("2026-09-16T12:00:00.000Z", "edge");
const RECENT = line("2026-12-14T00:00:00.000Z", "recent");

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("pruneAudit", () => {
	const cases: Array<{ name: string; existing?: string; days: number; wantRemoved: number; wantFile?: string }> = [
		{ name: "missing log is a no-op", days: 90, wantRemoved: 0 },
		{ name: "recent log is left untouched", existing: `${RECENT}\n`, days: 90, wantRemoved: 0, wantFile: `${RECENT}\n` },
		{ name: "entries older than the window are deleted", existing: `${OLD}\n${RECENT}\n`, days: 90, wantRemoved: 1, wantFile: `${RECENT}\n` },
		{ name: "an entry exactly at the cutoff is kept", existing: `${OLD}\n${EDGE}\n${RECENT}\n`, days: 90, wantRemoved: 1, wantFile: `${EDGE}\n${RECENT}\n` },
		{ name: "shorter retention removes more", existing: `${EDGE}\n${RECENT}\n`, days: 7, wantRemoved: 1, wantFile: `${RECENT}\n` },
		{ name: "everything old empties the log", existing: `${OLD}\n`, days: 90, wantRemoved: 1, wantFile: "" },
		{ name: "unparseable lines are dropped with old ones", existing: `not json\n${RECENT}\n`, days: 90, wantRemoved: 1, wantFile: `${RECENT}\n` },
	];

	for (const c of cases) {
		test(c.name, () => {
			const dir = mkdtempSync(join(tmpdir(), "autoreview-audit-"));
			dirs.push(dir);
			const path = join(dir, "audit.jsonl");
			if (c.existing !== undefined) writeFileSync(path, c.existing);
			const result = pruneAudit(path, c.days, NOW);
			expect(result).toEqual({ removed: c.wantRemoved });
			expect(existsSync(path) ? readFileSync(path, "utf8") : undefined).toBe(c.wantFile);
		});
	}
});
