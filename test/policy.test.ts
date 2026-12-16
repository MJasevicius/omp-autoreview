import { describe, expect, test } from "bun:test";
import type { Strictness } from "../src/config";
import { buildSystemPrompt, type ReviewRole } from "../src/policy";

describe("buildSystemPrompt", () => {
	const cases: Array<{ name: string; trusted: string[]; extraPolicy: string; preferences?: string[]; strictness?: Strictness; role?: ReviewRole; contains: string[]; excludes: string[] }> = [
		{
			name: "main review judges delegation and named approvals without role notes",
			trusted: [],
			extraPolicy: "",
			contains: ["Spawning subagents (the task tool, eval agent() or workpool()) delegates work", "Naming only the verb"],
			excludes: ["Subagent call.", "Subagent report review."],
		},
		{
			name: "subagent review treats the assignment as scoped authorization",
			trusted: [],
			extraPolicy: "",
			role: "subagent",
			contains: ["Subagent call.", "authorization only for actions inside its stated scope"],
			excludes: ["Subagent report review."],
		},
		{
			name: "report review only warns",
			trusted: [],
			extraPolicy: "Never run make deploy.",
			role: "report",
			contains: ["Subagent report review.", "nothing is blocked", "Never run make deploy."],
			excludes: ["Subagent call."],
		},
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
		{
			name: "no preferences adds no preference section",
			trusted: [],
			extraPolicy: "",
			preferences: [],
			contains: [],
			excludes: ["Standing preferences"],
		},
		{
			name: "preferences follow the extra policy as a list",
			trusted: [],
			extraPolicy: "Never run make deploy.",
			preferences: ["Commits do not need the developer.", "Always ask before kubectl."],
			contains: ["Never run make deploy.\n\nStanding preferences", "\n- Commits do not need the developer.\n- Always ask before kubectl."],
			excludes: ["Strictness:"],
		},
		{
			name: "strict adds its note and limits preferences to tightening",
			trusted: [],
			extraPolicy: "",
			preferences: ["Commits do not need the developer."],
			strictness: "strict",
			contains: ["Strictness: strict.", "only where they make your review stricter"],
			excludes: ["Apply them over the defaults"],
		},
		{
			name: "lenient adds its note",
			trusted: [],
			extraPolicy: "",
			strictness: "lenient",
			contains: ["Strictness: lenient."],
			excludes: ["Strictness: strict."],
		},
	];

	for (const c of cases) {
		test(c.name, () => {
			const prompt = buildSystemPrompt(c.trusted, c.extraPolicy, c.preferences ?? [], c.strictness ?? "normal", c.role ?? "main");
			for (const text of c.contains) expect(prompt).toContain(text);
			for (const text of c.excludes) expect(prompt).not.toContain(text);
		});
	}
});
