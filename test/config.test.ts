import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG, mergeConfig } from "../src/config";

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
