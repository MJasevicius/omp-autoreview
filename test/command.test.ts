import { describe, expect, test } from "bun:test";
import { completeSubcommand } from "../src/command";

describe("completeSubcommand", () => {
	const cases: Array<{ name: string; prefix: string; want: string[] }> = [
		{ name: "empty prefix lists every subcommand", prefix: "", want: ["status", "on", "off", "blocked", "model", "usage", "memory", "forget", "retention", "strictness"] },
		{ name: "blocked is offered", prefix: "b", want: ["blocked"] },
		{ name: "strictness is offered", prefix: "stri", want: ["strictness"] },
		{ name: "shared st prefix", prefix: "st", want: ["status", "strictness"] },
		{ name: "strictness argument lists every level", prefix: "strictness ", want: ["strictness lenient", "strictness normal", "strictness strict"] },
		{ name: "strictness argument filters by prefix", prefix: "strictness st", want: ["strictness strict"] },
		{ name: "unknown strictness argument", prefix: "strictness x", want: [] },
		{ name: "nothing after a complete level", prefix: "strictness strict ", want: [] },
		{ name: "shared m prefix", prefix: "m", want: ["model", "memory"] },
		{ name: "retention is offered", prefix: "ret", want: ["retention"] },
		{ name: "shared prefix lists both toggles", prefix: "o", want: ["on", "off"] },
		{ name: "partial name", prefix: "us", want: ["usage"] },
		{ name: "partial model", prefix: "mo", want: ["model"] },
		{ name: "full name still offered", prefix: "model", want: ["model"] },
		{ name: "unknown prefix", prefix: "x", want: [] },
		{ name: "case differs from handler", prefix: "Mo", want: [] },
		{ name: "model argument is free-form", prefix: "model ", want: [] },
		{ name: "model argument with text", prefix: "model openai/", want: [] },
	];

	for (const c of cases) {
		test(c.name, () => {
			expect(completeSubcommand(c.prefix).map(sub => sub.value)).toEqual(c.want);
		});
	}
});
