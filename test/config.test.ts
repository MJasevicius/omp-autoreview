import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, mergeConfig, saveSetting } from "../src/config";

describe("mergeConfig", () => {
	const cases: Array<{ name: string; raw: unknown; check: (config: typeof DEFAULT_CONFIG) => void; warnings: number }> = [
		{ name: "missing file uses defaults", raw: undefined, check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 0 },
		{ name: "overrides scalars", raw: { model: "anthropic/claude-haiku-5-5", timeoutMs: 5000 }, check: c => expect([c.model, c.timeoutMs]).toEqual(["anthropic/claude-haiku-5-5", 5000]), warnings: 0 },
		{ name: "lists extend defaults instead of replacing them", raw: { humanOnlyTools: ["bash"] }, check: c => expect(c.humanOnlyTools).toEqual([...DEFAULT_CONFIG.humanOnlyTools, "bash"]), warnings: 0 },
		{ name: "trusted entries are added", raw: { trusted: ["github.com/acme"] }, check: c => expect(c.trusted).toEqual(["github.com/acme"]), warnings: 0 },
		{ name: "invalid values keep defaults and warn", raw: { timeoutMs: -1, humanOnlyTools: "bash", model: 3 }, check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 3 },
		{ name: "unknown keys warn", raw: { modle: "x" }, check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 1 },
		{ name: "enabled defaults to true", raw: {}, check: c => expect(c.enabled).toBe(true), warnings: 0 },
		{ name: "enabled can be turned off", raw: { enabled: false }, check: c => expect(c.enabled).toBe(false), warnings: 0 },
		{ name: "non-boolean enabled warns and stays on", raw: { enabled: "no" }, check: c => expect(c.enabled).toBe(true), warnings: 1 },
		{ name: "retention defaults to 90 days", raw: {}, check: c => expect(c.auditRetentionDays).toBe(90), warnings: 0 },
		{ name: "retention is configurable", raw: { auditRetentionDays: 30 }, check: c => expect(c.auditRetentionDays).toBe(30), warnings: 0 },
		{ name: "fractional retention warns", raw: { auditRetentionDays: 1.5 }, check: c => expect(c.auditRetentionDays).toBe(90), warnings: 1 },
		{ name: "strictness defaults to normal", raw: {}, check: c => expect(c.strictness).toBe("normal"), warnings: 0 },
		{ name: "strictness can be strict", raw: { strictness: "strict" }, check: c => expect(c.strictness).toBe("strict"), warnings: 0 },
		{ name: "unknown strictness warns and stays normal", raw: { strictness: "paranoid" }, check: c => expect(c.strictness).toBe("normal"), warnings: 1 },
		{ name: "non-object warns", raw: ["x"], check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 1 },
	];

	for (const c of cases) {
		test(c.name, () => {
			const { config, warnings } = mergeConfig(c.raw);
			c.check(config);
			expect(warnings).toHaveLength(c.warnings);
		});
	}
});

describe("saveSetting", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	const model = (path: string) => saveSetting("model", "openai/gpt-5.2", path);
	const cases: Array<{ name: string; existing?: string; save: (path: string) => string | undefined; wantFile: string; wantError: boolean }> = [
		{ name: "creates the file and its directory", save: model, wantFile: '{\n\t"model": "openai/gpt-5.2"\n}\n', wantError: false },
		{
			name: "keeps other keys and replaces the model",
			existing: '{"trusted":["github.com/acme"],"model":"anthropic/claude-sonnet-5"}',
			save: model,
			wantFile: '{\n\t"trusted": [\n\t\t"github.com/acme"\n\t],\n\t"model": "openai/gpt-5.2"\n}\n',
			wantError: false,
		},
		{
			name: "saves retention days as a number",
			existing: '{"model":"x"}',
			save: path => saveSetting("auditRetentionDays", 30, path),
			wantFile: '{\n\t"model": "x",\n\t"auditRetentionDays": 30\n}\n',
			wantError: false,
		},
		{
			name: "saves strictness",
			existing: '{"model":"x"}',
			save: path => saveSetting("strictness", "strict", path),
			wantFile: '{\n\t"model": "x",\n\t"strictness": "strict"\n}\n',
			wantError: false,
		},
		{ name: "invalid JSON is left untouched", existing: '{"trusted": [', save: model, wantFile: '{"trusted": [', wantError: true },
		{ name: "non-object JSON is left untouched", existing: '["x"]', save: model, wantFile: '["x"]', wantError: true },
	];

	for (const c of cases) {
		test(c.name, () => {
			const dir = mkdtempSync(join(tmpdir(), "autoreview-config-"));
			dirs.push(dir);
			const path = join(dir, "nested", "autoreview.json");
			if (c.existing !== undefined) {
				mkdirSync(join(dir, "nested"));
				writeFileSync(path, c.existing);
			}
			const error = c.save(path);
			expect(error !== undefined).toBe(c.wantError);
			expect(existsSync(path) ? readFileSync(path, "utf8") : "").toBe(c.wantFile);
		});
	}
});
