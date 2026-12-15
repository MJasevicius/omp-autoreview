import { describe, expect, test } from "bun:test";
import { type RuleId, route } from "../src/route";

const HOME = "/Users/dev";
const HUMAN_ONLY = ["delete", "mcp__atlassian_editjiraissue"];
const PROTECTED = [`${HOME}/.omp`, `${HOME}/.claude`, `${HOME}/vault`];

describe("route", () => {
	const cases: Array<{ name: string; toolName: string; reason?: string; input: unknown; want: "human" | "classify"; whyIncludes?: string; rules?: RuleId[] }> = [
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
		{ name: "missing input goes to the human", toolName: "bash", input: undefined, want: "human", whyIncludes: "no recorded input", rules: [] },
		{ name: "git push as python argv list", toolName: "eval", input: { code: 'subprocess.run(["git", "push", "origin"])' }, want: "human", rules: ["git-push"] },
		{ name: "git commit in bun shell template", toolName: "eval", input: { language: "js", code: "await $`git commit -m x`" }, want: "human", rules: ["git-commit"] },
		{ name: "commit then push reports both rules", toolName: "bash", input: { command: "git commit -m x && git push" }, want: "human", rules: ["git-commit", "git-push"] },
		{ name: "push word inside a commit message is not a push", toolName: "bash", input: { command: 'git commit -m "push the fix"' }, want: "human", rules: ["git-commit"] },
		{ name: "gh pr merge", toolName: "bash", input: { command: "gh pr merge 12 --squash" }, want: "human", whyIncludes: "gh pr merge", rules: ["gh-publish"] },
		{ name: "gh pr close as argv list", toolName: "eval", input: { code: 'run(["gh", "pr", "close", "7"])' }, want: "human", rules: ["gh-publish"] },
		{ name: "gh release create", toolName: "bash", input: { command: "gh release create v1.0.0 --notes x" }, want: "human", rules: ["gh-publish"] },
		{ name: "gh pr view stays with classifier", toolName: "bash", input: { command: "gh pr view 12 --json mergeable" }, want: "classify" },
		{ name: "gh release list stays with classifier", toolName: "bash", input: { command: "gh release list" }, want: "classify" },
		{ name: "protected path wins over a relaxable rule", toolName: "bash", input: { command: `git -C ${HOME}/.omp commit -am x` }, want: "human", whyIncludes: "protected path", rules: [] },
		{ name: "rule reason is not relaxable", toolName: "bash", reason: "Prompt required by bash pattern: git commit*", input: { command: "git commit" }, want: "human", rules: [] },
	];

	for (const c of cases) {
		test(c.name, () => {
			const got = route({ toolName: c.toolName, reason: c.reason, input: c.input }, HUMAN_ONLY, PROTECTED, HOME);
			expect(got.kind).toBe(c.want);
			if (got.kind !== "human") return;
			if (c.whyIncludes) expect(got.why).toContain(c.whyIncludes);
			if (c.rules) expect(got.rules).toEqual(c.rules);
		});
	}
});
