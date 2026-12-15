import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { RELAXABLE_RULES, type RuleId } from "./route";

export interface MemoryEntry {
	id: number;
	text: string;
	relax: RuleId[];
	added: string;
}

export interface LoadedMemory {
	entries: MemoryEntry[];
	error?: string;
}

export interface MemoryParams {
	action: "add" | "remove" | "list";
	text?: string;
	relax?: RuleId[];
	id?: number;
}

export interface MemoryDeps {
	path: string;
	canChange: boolean;
	relaxActive: boolean;
	confirm: (title: string, message: string) => Promise<boolean>;
	now: () => Date;
}

export const MAX_ENTRIES = 50;
export const MAX_TEXT = 500;

const RULE_LABELS: Record<RuleId, string> = {
	"git-commit": "git commits",
	"git-push": "git pushes",
	"gh-publish": "gh pr merge/close and gh release",
};

function isEntry(value: unknown): value is MemoryEntry {
	if (!value || typeof value !== "object") return false;
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.id === "number" &&
		Number.isInteger(entry.id) &&
		typeof entry.text === "string" &&
		typeof entry.added === "string" &&
		Array.isArray(entry.relax) &&
		entry.relax.every(rule => RELAXABLE_RULES.includes(rule as RuleId))
	);
}

export function loadMemory(path: string): LoadedMemory {
	if (!existsSync(path)) return { entries: [] };
	try {
		const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
		const entries = raw && typeof raw === "object" && "entries" in raw ? raw.entries : undefined;
		if (!Array.isArray(entries) || !entries.every(isEntry)) return { entries: [], error: `${path} is not a valid memory file; ignoring it` };
		return { entries };
	} catch (error) {
		return { entries: [], error: `cannot read ${path}: ${(error as Error).message}; ignoring it` };
	}
}

export function saveMemory(path: string, entries: MemoryEntry[]): string | undefined {
	try {
		mkdirSync(dirname(path), { recursive: true });
		const temp = `${path}.${process.pid}.tmp`;
		writeFileSync(temp, `${JSON.stringify({ entries }, null, "\t")}\n`);
		renameSync(temp, path);
		return undefined;
	} catch (error) {
		return (error as Error).message;
	}
}

export function relaxedRules(entries: MemoryEntry[]): RuleId[] {
	return [...new Set(entries.flatMap(entry => entry.relax))];
}

export function describeEntry(entry: MemoryEntry, relaxActive: boolean): string {
	if (entry.relax.length === 0) return `#${entry.id} ${entry.text}`;
	const state = relaxActive ? "" : ", inactive in strict mode";
	return `#${entry.id} ${entry.text} [reviewed instead of always asking: ${entry.relax.map(rule => RULE_LABELS[rule]).join(", ")}${state}]`;
}

export function describeMemory(entries: MemoryEntry[], relaxActive: boolean): string {
	if (entries.length === 0) return "auto-review memory is empty";
	return ["auto-review memory", ...entries.map(entry => describeEntry(entry, relaxActive))].join("\n");
}

export function removeEntry(path: string, id: number): string {
	const loaded = loadMemory(path);
	if (loaded.error) return loaded.error;
	if (!loaded.entries.some(entry => entry.id === id)) return `auto-review memory has no entry #${id}`;
	const error = saveMemory(path, loaded.entries.filter(entry => entry.id !== id));
	return error ? `auto-review memory not saved: ${error}` : `auto-review memory: removed #${id}`;
}

async function add(params: MemoryParams, entries: MemoryEntry[], deps: MemoryDeps): Promise<string> {
	const text = params.text?.trim() ?? "";
	if (!text) return "Nothing saved: text is required.";
	if (text.length > MAX_TEXT) return `Nothing saved: text is longer than ${MAX_TEXT} characters.`;
	if (entries.length >= MAX_ENTRIES) return `Nothing saved: memory already holds ${MAX_ENTRIES} entries; remove one first.`;
	const entry: MemoryEntry = {
		id: Math.max(0, ...entries.map(item => item.id)) + 1,
		text,
		relax: [...new Set(params.relax ?? [])],
		added: deps.now().toISOString(),
	};
	if (!(await deps.confirm("Auto-review memory: add", `Remember for every future review?\n\n${describeEntry(entry, deps.relaxActive)}`))) {
		return "The user declined; nothing saved.";
	}
	const error = saveMemory(deps.path, [...entries, entry]);
	if (error) return `Nothing saved: ${error}`;
	const inactive = !deps.relaxActive && entry.relax.length > 0 ? " Its relax flags have no effect while strictness is strict." : "";
	return `Saved as #${entry.id}. It applies from the next review.${inactive}`;
}

async function remove(params: MemoryParams, entries: MemoryEntry[], deps: MemoryDeps): Promise<string> {
	if (params.id === undefined) return "Nothing removed: id is required.";
	const entry = entries.find(item => item.id === params.id);
	if (!entry) return `No memory entry #${params.id}.`;
	if (!(await deps.confirm("Auto-review memory: remove", `Forget this preference?\n\n${describeEntry(entry, deps.relaxActive)}`))) {
		return "The user declined; nothing removed.";
	}
	const error = saveMemory(deps.path, entries.filter(item => item.id !== entry.id));
	return error ? `Nothing removed: ${error}` : `Removed #${entry.id}.`;
}

export async function runMemoryAction(params: MemoryParams, deps: MemoryDeps): Promise<string> {
	const loaded = loadMemory(deps.path);
	if (loaded.error) return loaded.error;
	if (params.action === "list") return describeMemory(loaded.entries, deps.relaxActive);
	if (!deps.canChange) return "Memory can only be changed from the main agent of an interactive session.";
	return params.action === "add" ? add(params, loaded.entries, deps) : remove(params, loaded.entries, deps);
}
