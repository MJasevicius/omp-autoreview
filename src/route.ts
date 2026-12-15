import { homedir } from "node:os";

export interface ApprovalRequest {
	toolName: string;
	reason?: string;
	input: unknown;
}

export type Route = { kind: "human"; why: string } | { kind: "classify" };

const GIT_PUBLISH = /\bgit\b[^;&|\n]*?\s(commit|push)\b/;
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

export function route(request: ApprovalRequest, humanOnlyTools: string[], protectedPaths: string[], home = homedir()): Route {
	if (request.reason) return { kind: "human", why: `rule: ${request.reason}` };
	if (humanOnlyTools.includes(request.toolName)) return { kind: "human", why: `human-only tool ${request.toolName}` };
	const texts = stringLeaves(request.input);
	const publish = texts.map(text => GIT_PUBLISH.exec(text)).find(match => match !== null);
	if (publish) return { kind: "human", why: `git ${publish[1]} needs you` };
	if (request.toolName === "eval" && texts.some(text => EVAL_COMMIT.test(text))) return { kind: "human", why: "eval commit needs you" };
	const path = touchesProtectedPath(texts, protectedPaths, home);
	if (path) return { kind: "human", why: `touches protected path ${path}` };
	return { kind: "classify" };
}
