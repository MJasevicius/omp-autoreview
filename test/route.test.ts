import { describe, expect, test } from "bun:test";
import { route } from "../src/route";

const HOME = "/Users/dev";
const HUMAN_ONLY = ["delete", "mcp__atlassian_editjiraissue"];
const PROTECTED = [`${HOME}/.omp`, `${HOME}/.claude`, `${HOME}/vault`];

describe("route", () => {
	const cases: Array<{ name: string; toolName: string; reason?: string; input: unknown; want: "human" | "classify"; whyIncludes?: string }> = [
		{ name: "plain bash goes to classifier", toolName: "bash", input: { command: "go build ./..." }, want: "classify" },
		{ name: "prompt with a rule reason stays human", toolName: "bash", reason: "Prompt required by bash pattern: git push*", input: { command: "git push" }, want: "human", whyIncludes: "rule:" },
		{ name: "human-only tool", toolName: "mcp__atlassian_editjiraissue", input: { issueIdOrKey: "PROJ-1" }, want: "human", whyIncludes: "human-only" },
		{ name: "delete tool", toolName: "delete", input: { path: "a.txt" }, want: "human" },
		{ name: "git commit inside compound bash", toolName: "bash", input: { command: "cd repo && git commit -m x" }, want: "human", whyIncludes: "git commit" },
		{ name: "git push with global flag", toolName: "bash", input: { command: "git -C repo push origin main" }, want: "human", whyIncludes: "git push" },
		{ name: "git push hidden in eval code", toolName: "eval", input: { code: "sh('git push --force')" }, want: "human" },
		{ name: "git log is not publishing", toolName: "bash", input: { command: "git log --oneline -5" }, want: "classify" },
		{ name: "commit word without git", toolName: "bash", input: { command: "echo commit push" }, want: "classify" },
		{ name: "push in a later segment after git", toolName: "bash", input: { command: "git status; echo push" }, want: "classify" },
		{ name: "git with no-pager flag then push", toolName: "bash", input: { command: "git --no-pager push" }, want: "human" },
		{ name: "draft commit in python eval", toolName: "eval", input: { language: "py", code: 'd = await commit.draft()\nawait d.commit("fix: x", ["- y"])' }, want: "human", whyIncludes: "eval commit" },
		{ name: "draft commit in js eval from an earlier cell", toolName: "eval", input: { language: "js", code: 'await draft.commit ("docs: y", { body: ["- z"] })' }, want: "human", whyIncludes: "eval commit" },
		{ name: "draft without commit stays with classifier", toolName: "eval", input: { language: "py", code: "d = await commit.draft()\nawait d.show()" }, want: "classify" },
		{ name: "commit call in edited source stays with classifier", toolName: "edit", input: { input: "@@:open src/db.ts\n@@:find\na\n@@:rep\nawait tx.commit()" }, want: "classify" },
		{ name: "absolute protected path", toolName: "write", input: { path: `${HOME}/.omp/agent/config.yml`, content: "x" }, want: "human", whyIncludes: ".omp" },
		{ name: "tilde protected path in bash", toolName: "bash", input: { command: "cat ~/.claude/settings.json" }, want: "human" },
		{ name: "HOME variable protected path", toolName: "bash", input: { command: "rm $HOME/vault/notes.txt" }, want: "human" },
		{ name: "project .claude directory", toolName: "edit", input: { input: "@@:open .claude/settings.local.json\n@@:find\na\n@@:rep\nb" }, want: "human", whyIncludes: ".claude" },
		{ name: "project .omp directory goes to classifier", toolName: "edit", input: { input: "@@:open .omp/plugin-overrides.json\n@@:find\na\n@@:rep\nb" }, want: "classify" },
		{ name: "nested array input reaches protected path", toolName: "ast_edit", input: { ops: [{ path: `${HOME}/.omp/agent/RULES.md` }] }, want: "human" },
		{ name: "similar name is not protected", toolName: "bash", input: { command: "ls my.omphalos/ x.ompx" }, want: "classify" },
		{ name: "edit inside a normal repo", toolName: "edit", input: { input: "@@:open src/main.go\n@@:find\na\n@@:rep\nb" }, want: "classify" },
		{ name: "missing input", toolName: "bash", input: undefined, want: "classify" },
	];

	for (const c of cases) {
		test(c.name, () => {
			const got = route({ toolName: c.toolName, reason: c.reason, input: c.input }, HUMAN_ONLY, PROTECTED, HOME);
			expect(got.kind).toBe(c.want);
			if (c.whyIncludes && got.kind === "human") expect(got.why).toContain(c.whyIncludes);
		});
	}
});
