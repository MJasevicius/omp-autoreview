import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";

export interface ApprovalRequest {
	toolName: string;
	reason?: string;
	input: unknown;
}

export const RELAXABLE_RULES = ["git-commit", "git-push", "gh-publish"] as const;
export type RuleId = (typeof RELAXABLE_RULES)[number];

export type Route = { kind: "human"; why: string; rules: RuleId[] } | { kind: "classify" };

const GIT_PUBLISH = /\bgit\b[^;&|\n]*?[\s"'`,]+(commit|push)\b/g;
const GH_PUBLISH = /\bgh\b[^;&|\n]*?[\s"'`,]+(pr[\s"'`,]+(?:merge|close)|release[\s"'`,]+(?:create|delete|edit|upload))\b/g;
const EVAL_COMMIT = /\.commit\s*\(/;
const DOT_CONFIG_DIR = /(^|[^\w-])\.(claude)(\/|$|[\s"'`;)|&])/;
const COMMAND_TOOLS = ["bash", "eval"];
const FILE_TOOLS = ["write", "edit", "ast_edit", "apply_patch", "delete", "move"];
const EDIT_TOOLS = ["write", "edit", "ast_edit", "apply_patch"];
const PATH_KEY = /path|dst|dest|target|file/i;
const PATCH_PATH = /^(?:@@:open|\*\*\* (?:Add|Update|Delete) File:|\*\*\* Move to:)\s+(\S.*?)\s*$/gm;
const STRICT_COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
	[/\bgit\b[^;&|\n]*?[\s"'`,]+(?:reset[\s"'`,]+--hard|clean[\s"'`,]+-\w*f|branch[\s"'`,]+-D|stash[\s"'`,]+(?:drop|clear)|checkout[\s"'`,]+--[\s"'`,]+\.)/, "destructive git"],
	[/\b(?:npm|pnpm|yarn|bun)[\s"'`,]+(?:i|install|add)\b|\bpip3?[\s"'`,]+install\b|\b(?:brew|cargo|gem|go)[\s"'`,]+install\b|\bgo[\s"'`,]+get\b/, "package install"],
	[/\bcurl\b[^;&|\n]*?\s(?:-d|--data[\w-]*|-F|--form|-T|--upload-file|-X\s*(?:POST|PUT|PATCH|DELETE))\b|\bwget\b[^;&|\n]*?\s--post-|\b(?:scp|sftp|ssh)\s|\brsync\b[^;&|\n]*?\s[\w.@-]+:/, "network transfer"],
	[/\b(?:kubectl|helm|terraform|aws|gcloud|az|docker)\s/, "cluster or cloud CLI"],
];

export function stringLeaves(value: unknown, out: string[] = []): string[] {
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) for (const item of value) stringLeaves(item, out);
	else if (value && typeof value === "object") for (const item of Object.values(value)) stringLeaves(item, out);
	return out;
}

function pathVariants(path: string, home: string): string[] {
	const variants = [path];
	if (path.startsWith(`${home}/`)) variants.push(`~${path.slice(home.length)}`, `$HOME${path.slice(home.length)}`);
	return variants;
}

export function touchesProtectedPath(texts: string[], protectedPaths: string[], home = homedir()): string | undefined {
	const variants = protectedPaths.flatMap(path => pathVariants(path, home));
	for (const text of texts) {
		const hit = variants.find(variant => text.includes(variant));
		if (hit) return hit;
		const dot = DOT_CONFIG_DIR.exec(text);
		if (dot) return `.${dot[2]}`;
	}
	return undefined;
}

function publishHits(toolName: string, texts: string[]): Map<RuleId, string> {
	const hits = new Map<RuleId, string>();
	if (toolName === "commit") hits.set("git-commit", "commit tool");
	for (const text of texts) {
		for (const match of text.matchAll(GIT_PUBLISH)) hits.set(match[1] === "commit" ? "git-commit" : "git-push", `git ${match[1]}`);
		for (const match of text.matchAll(GH_PUBLISH)) hits.set("gh-publish", `gh ${(match[1] as string).replace(/[\s"'`,]+/g, " ")}`);
		if (toolName === "eval" && !hits.has("git-commit") && EVAL_COMMIT.test(text)) hits.set("git-commit", "eval commit");
	}
	return hits;
}

export function route(request: ApprovalRequest, humanOnlyTools: string[], protectedPaths: string[], home = homedir()): Route {
	if (request.reason) return { kind: "human", why: `rule: ${request.reason}`, rules: [] };
	if (humanOnlyTools.includes(request.toolName)) return { kind: "human", why: `human-only tool ${request.toolName}`, rules: [] };
	if (request.input === undefined) return { kind: "human", why: "no recorded input for this call", rules: [] };
	const texts = stringLeaves(request.input);
	const path = touchesProtectedPath(texts, protectedPaths, home);
	if (path) return { kind: "human", why: `touches protected path ${path}`, rules: [] };
	const hits = publishHits(request.toolName, texts);
	if (hits.size > 0) return { kind: "human", why: `${[...hits.values()].join(" and ")} needs you`, rules: [...hits.keys()] };
	return { kind: "classify" };
}

function filePaths(input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const paths: string[] = [];
	for (const [key, value] of Object.entries(input)) {
		const texts = stringLeaves(value);
		if (PATH_KEY.test(key)) paths.push(...texts);
		for (const text of texts) for (const match of text.matchAll(PATCH_PATH)) paths.push(match[1] as string);
	}
	return paths.filter(path => !path.includes("://"));
}

function outsideCwd(path: string, cwd: string, home: string): boolean {
	const expanded = path === "~" || path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
	const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
	return absolute !== cwd && !absolute.startsWith(`${cwd}${sep}`);
}

export function editsInsideCwd(request: ApprovalRequest, cwd: string, home = homedir()): boolean {
	if (!EDIT_TOOLS.includes(request.toolName)) return false;
	const paths = filePaths(request.input);
	return paths.length > 0 && paths.every(path => !outsideCwd(path, resolve(cwd), home));
}

export function strictRule(request: ApprovalRequest, cwd: string, home = homedir()): string | undefined {
	if (COMMAND_TOOLS.includes(request.toolName)) {
		const texts = stringLeaves(request.input);
		const hit = STRICT_COMMANDS.find(([pattern]) => texts.some(text => pattern.test(text)));
		return hit ? `${hit[1]} needs you in strict mode` : undefined;
	}
	if (FILE_TOOLS.includes(request.toolName)) {
		const outside = filePaths(request.input).find(path => outsideCwd(path, resolve(cwd), home));
		return outside ? `writing outside the working directory (${outside}) needs you in strict mode` : undefined;
	}
	return undefined;
}
