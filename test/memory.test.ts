import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_ENTRIES, MAX_TEXT, type MemoryEntry, type MemoryParams, relaxedRules, removeEntry, runMemoryAction } from "../src/memory";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const entry = (id: number, text: string, relax: MemoryEntry["relax"] = []): MemoryEntry => ({ id, text, relax, added: "2026-12-01T00:00:00.000Z" });
const file = (entries: MemoryEntry[]) => `${JSON.stringify({ entries }, null, "\t")}\n`;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempPath(existing?: string): string {
	const dir = mkdtempSync(join(tmpdir(), "autoreview-memory-"));
	dirs.push(dir);
	const path = join(dir, "autoreview-memory.json");
	if (existing !== undefined) writeFileSync(path, existing);
	return path;
}

describe("runMemoryAction", () => {
	const commits = entry(1, "Commits do not need the developer.", ["git-commit"]);
	const full = Array.from({ length: MAX_ENTRIES }, (_, i) => entry(i + 1, `rule ${i + 1}`));
	const cases: Array<{
		name: string;
		existing?: string;
		params: MemoryParams;
		canChange?: boolean;
		relaxActive?: boolean;
		answer?: boolean;
		wantText: string;
		wantFile?: string;
		wantConfirms: number;
	}> = [
		{ name: "list with no file", params: { action: "list" }, wantText: "auto-review memory is empty", wantConfirms: 0 },
		{ name: "list shows ids and relaxed rules", existing: file([commits]), params: { action: "list" }, wantText: "#1 Commits do not need the developer. [reviewed instead of always asking: git commits]", wantConfirms: 0 },
		{ name: "list marks relax flags inactive in strict mode", existing: file([commits]), params: { action: "list" }, relaxActive: false, wantText: "git commits, inactive in strict mode]", wantConfirms: 0 },
		{
			name: "add in strict mode says relax flags have no effect",
			params: { action: "add", text: "Commits are fine.", relax: ["git-commit"] },
			relaxActive: false,
			answer: true,
			wantText: "Its relax flags have no effect while strictness is strict.",
			wantFile: file([{ id: 1, text: "Commits are fine.", relax: ["git-commit"], added: NOW.toISOString() }]),
			wantConfirms: 1,
		},
		{
			name: "confirmed add creates the file",
			params: { action: "add", text: "  Always ask before kubectl.  " },
			answer: true,
			wantText: "Saved as #1",
			wantFile: file([{ id: 1, text: "Always ask before kubectl.", relax: [], added: NOW.toISOString() }]),
			wantConfirms: 1,
		},
		{
			name: "add takes the next id and dedupes relax",
			existing: file([entry(4, "old")]),
			params: { action: "add", text: "Pushes to my fork are fine.", relax: ["git-push", "git-push"] },
			answer: true,
			wantText: "Saved as #5",
			wantFile: file([entry(4, "old"), { id: 5, text: "Pushes to my fork are fine.", relax: ["git-push"], added: NOW.toISOString() }]),
			wantConfirms: 1,
		},
		{ name: "declined add saves nothing", params: { action: "add", text: "x" }, answer: false, wantText: "declined", wantConfirms: 1 },
		{ name: "subagent or headless add is refused before asking", params: { action: "add", text: "x" }, canChange: false, answer: true, wantText: "main agent of an interactive session", wantConfirms: 0 },
		{ name: "blank text is refused", params: { action: "add", text: "   " }, answer: true, wantText: "text is required", wantConfirms: 0 },
		{ name: "overlong text is refused", params: { action: "add", text: "x".repeat(MAX_TEXT + 1) }, answer: true, wantText: `longer than ${MAX_TEXT}`, wantConfirms: 0 },
		{ name: "full memory is refused", existing: file(full), params: { action: "add", text: "one more" }, answer: true, wantText: `already holds ${MAX_ENTRIES}`, wantFile: file(full), wantConfirms: 0 },
		{ name: "confirmed remove deletes the entry", existing: file([commits, entry(2, "keep")]), params: { action: "remove", id: 1 }, answer: true, wantText: "Removed #1", wantFile: file([entry(2, "keep")]), wantConfirms: 1 },
		{ name: "declined remove keeps the entry", existing: file([commits]), params: { action: "remove", id: 1 }, answer: false, wantText: "declined", wantFile: file([commits]), wantConfirms: 1 },
		{ name: "remove of an unknown id", existing: file([commits]), params: { action: "remove", id: 9 }, answer: true, wantText: "No memory entry #9", wantFile: file([commits]), wantConfirms: 0 },
		{ name: "remove without id", existing: file([commits]), params: { action: "remove" }, answer: true, wantText: "id is required", wantFile: file([commits]), wantConfirms: 0 },
		{ name: "corrupt file is reported and left alone", existing: '{"entries": [', params: { action: "add", text: "x" }, answer: true, wantText: "cannot read", wantFile: '{"entries": [', wantConfirms: 0 },
		{ name: "invalid relax rule makes the file invalid", existing: '{"entries":[{"id":1,"text":"x","relax":["rm-rf"],"added":"t"}]}', params: { action: "list" }, wantText: "not a valid memory file", wantConfirms: 0 },
	];

	for (const c of cases) {
		test(c.name, async () => {
			const path = tempPath(c.existing);
			let confirms = 0;
			const text = await runMemoryAction(c.params, {
				path,
				canChange: c.canChange ?? true,
				relaxActive: c.relaxActive ?? true,
				confirm: async () => {
					confirms += 1;
					return c.answer ?? false;
				},
				now: () => NOW,
			});
			expect(text).toContain(c.wantText);
			expect(confirms).toBe(c.wantConfirms);
			expect(existsSync(path) ? readFileSync(path, "utf8") : undefined).toBe(c.wantFile ?? c.existing);
		});
	}
});

describe("removeEntry", () => {
	const cases: Array<{ name: string; existing?: string; id: number; wantText: string; wantFile?: string }> = [
		{ name: "removes by id", existing: file([entry(1, "a"), entry(2, "b")]), id: 2, wantText: "removed #2", wantFile: file([entry(1, "a")]) },
		{ name: "unknown id leaves the file", existing: file([entry(1, "a")]), id: 3, wantText: "no entry #3", wantFile: file([entry(1, "a")]) },
		{ name: "missing file", id: 1, wantText: "no entry #1" },
	];

	for (const c of cases) {
		test(c.name, () => {
			const path = tempPath(c.existing);
			expect(removeEntry(path, c.id)).toContain(c.wantText);
			expect(existsSync(path) ? readFileSync(path, "utf8") : undefined).toBe(c.wantFile);
		});
	}
});

describe("relaxedRules", () => {
	const cases: Array<{ name: string; entries: MemoryEntry[]; want: MemoryEntry["relax"] }> = [
		{ name: "no entries", entries: [], want: [] },
		{ name: "notes without relax", entries: [entry(1, "a")], want: [] },
		{ name: "union without duplicates", entries: [entry(1, "a", ["git-commit"]), entry(2, "b", ["git-commit", "gh-publish"])], want: ["git-commit", "gh-publish"] },
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(relaxedRules(c.entries)).toEqual(c.want);
		});
	}
});
