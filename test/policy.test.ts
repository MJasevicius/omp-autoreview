import { describe, expect, test } from "bun:test";
import { buildSystemPrompt } from "../src/policy";

describe("buildSystemPrompt", () => {
	const cases: Array<{ name: string; trusted: string[]; extraPolicy: string; contains: string[]; excludes: string[] }> = [
		{
			name: "defaults trust only the repo and localhost",
			trusted: [],
			extraPolicy: "",
			contains: ["Trusted: the current working repository and its configured remotes, localhost.\n"],
			excludes: ["Additional policy"],
		},
		{
			name: "configured trusted entries follow the built-ins",
			trusted: ["github.com/acme", "acme.atlassian.net"],
			extraPolicy: "",
			contains: ["Trusted: the current working repository and its configured remotes, localhost, github.com/acme, acme.atlassian.net.\n"],
			excludes: ["Additional policy"],
		},
		{
			name: "extra policy is trimmed and appended",
			trusted: [],
			extraPolicy: "  Never run make deploy.\n",
			contains: ["\n\nAdditional policy from the developer:\nNever run make deploy."],
			excludes: ["deploy.\n"],
		},
		{
			name: "blank extra policy adds nothing",
			trusted: [],
			extraPolicy: " \n ",
			contains: [],
			excludes: ["Additional policy"],
		},
	];

	for (const c of cases) {
		test(c.name, () => {
			const prompt = buildSystemPrompt(c.trusted, c.extraPolicy);
			for (const text of c.contains) expect(prompt).toContain(text);
			for (const text of c.excludes) expect(prompt).not.toContain(text);
		});
	}
});
