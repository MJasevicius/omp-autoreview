export interface BlockedCall {
	id: number;
	toolName: string;
	input: unknown;
	reason: string;
	at: string;
}

export interface BlockedLog {
	entries: BlockedCall[];
	grants: Set<string>;
	nextId: number;
}

export const MAX_BLOCKED = 20;

export function emptyBlockedLog(): BlockedLog {
	return { entries: [], grants: new Set(), nextId: 1 };
}

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([key, item]) => [key, canonical(item)]),
	);
}

export function callKey(toolName: string, input: unknown): string {
	return `${toolName}\n${JSON.stringify(canonical(input ?? null))}`;
}

export function recordBlock(log: BlockedLog, call: Omit<BlockedCall, "id">): BlockedCall {
	const entry = { ...call, id: log.nextId++ };
	log.entries.push(entry);
	if (log.entries.length > MAX_BLOCKED) log.entries.shift();
	return entry;
}

export function approveRetry(log: BlockedLog, id: number): BlockedCall | undefined {
	const index = log.entries.findIndex(entry => entry.id === id);
	if (index < 0) return undefined;
	const [entry] = log.entries.splice(index, 1) as [BlockedCall];
	log.grants.add(callKey(entry.toolName, entry.input));
	return entry;
}

export function consumeGrant(log: BlockedLog, toolName: string, input: unknown): boolean {
	return log.grants.delete(callKey(toolName, input));
}
