import { homedir } from "node:os";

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
