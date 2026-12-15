import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, mergeConfig, saveModel } from "../src/config";

describe("mergeConfig", () => {
	const cases: Array<{ name: string; raw: unknown; check: (config: typeof DEFAULT_CONFIG) => void; warnings: number }> = [
		{ name: "missing file uses defaults", raw: undefined, check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 0 },
		{ name: "overrides scalars", raw: { model: "anthropic/claude-haiku-5-5", timeoutMs: 5000 }, check: c => expect([c.model, c.timeoutMs]).toEqual(["anthropic/claude-haiku-5-5", 5000]), warnings: 0 },
		{ name: "lists extend defaults instead of replacing them", raw: { humanOnlyTools: ["bash"] }, check: c => expect(c.humanOnlyTools).toEqual([...DEFAULT_CONFIG.humanOnlyTools, "bash"]), warnings: 0 },
		{ name: "trusted entries are added", raw: { trusted: ["github.com/acme"] }, check: c => expect(c.trusted).toEqual(["github.com/acme"]), warnings: 0 },
		{ name: "invalid values keep defaults and warn", raw: { timeoutMs: -1, humanOnlyTools: "bash", model: 3 }, check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 3 },
		{ name: "unknown keys warn", raw: { modle: "x" }, check: c => expect(c).toEqual(DEFAULT_CONFIG), warnings: 1 },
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

describe("saveModel", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	const cases: Array<{ name: string; existing?: string; wantFile: string; wantError: boolean }> = [
		{ name: "creates the file and its directory", wantFile: '{\n\t"model": "openai/gpt-5.2"\n}\n', wantError: false },
		{
			name: "keeps other keys and replaces the model",
			existing: '{"trusted":["github.com/acme"],"model":"anthropic/claude-sonnet-5"}',
			wantFile: '{\n\t"trusted": [\n\t\t"github.com/acme"\n\t],\n\t"model": "openai/gpt-5.2"\n}\n',
			wantError: false,
		},
		{ name: "invalid JSON is left untouched", existing: '{"trusted": [', wantFile: '{"trusted": [', wantError: true },
		{ name: "non-object JSON is left untouched", existing: '["x"]', wantFile: '["x"]', wantError: true },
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
			const error = saveModel("openai/gpt-5.2", path);
			expect(error !== undefined).toBe(c.wantError);
			expect(existsSync(path) ? readFileSync(path, "utf8") : "").toBe(c.wantFile);
		});
	}
});
