export interface TranscriptBudget {
	pinnedChars: number;
	userChars: number;
	callChars: number;
	perEntryChars: number;
}

export const DEFAULT_BUDGET: TranscriptBudget = { pinnedChars: 3_000, userChars: 8_000, callChars: 4_000, perEntryChars: 1_500 };

const BOUNDARY = /\b(?:don['’]?t|do not|never|must not|stop)\b/i;

interface Line {
	order: number;
	kind: "user" | "call";
	text: string;
}

export function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	const half = Math.floor((max - 20) / 2);
	return `${text.slice(0, half)} …[${text.length - 2 * half} chars cut]… ${text.slice(-half)}`;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function userText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map(block => record(block))
		.filter(block => block?.type === "text" && typeof block.text === "string")
		.map(block => block?.text as string)
		.join("\n");
}

function toolCalls(content: unknown): string[] {
	if (!Array.isArray(content)) return [];
	return content
		.map(block => record(block))
		.filter(block => block?.type === "toolCall" && typeof block.name === "string")
		.map(block => `${block?.name as string} ${JSON.stringify(withoutDescription(block?.arguments))}`);
}

function withoutDescription(args: unknown): unknown {
	const fields = record(args);
	if (!fields || !("i" in fields)) return args ?? {};
	const { i: _description, ...rest } = fields;
	return rest;
}

export function callDescription(entries: unknown[], toolCallId: string): string | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const content = record(record(entries[i])?.message)?.content;
		if (!Array.isArray(content)) continue;
		const call = content.map(block => record(block)).find(block => block?.type === "toolCall" && block.id === toolCallId);
		if (!call) continue;
		const intent = record(call.arguments)?.i;
		return typeof intent === "string" && intent.trim() !== "" ? intent.trim() : undefined;
	}
	return undefined;
}

export function extractLines(entries: unknown[], perEntryChars: number): Line[] {
	const lines: Line[] = [];
	entries.forEach((raw, order) => {
		const entry = record(raw);
		const message = record(entry?.message);
		if (entry?.type !== "message" || !message) return;
		if (message.role === "user") {
			const text = userText(message.content).trim();
			if (text) lines.push({ order, kind: "user", text: clip(text, perEntryChars) });
		} else if (message.role === "assistant") {
			for (const call of toolCalls(message.content)) lines.push({ order, kind: "call", text: clip(call, perEntryChars) });
		}
	});
	return lines;
}

function newestWithin(lines: Line[], budget: number): Line[] {
	const kept: Line[] = [];
	let used = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i] as Line;
		if (used + line.text.length > budget) break;
		kept.push(line);
		used += line.text.length;
	}
	return kept;
}

function pinnedUsers(users: Line[], budget: number): Line[] {
	const [first, ...rest] = users;
	if (!first) return [];
	return [first, ...newestWithin(rest.filter(line => BOUNDARY.test(line.text)), budget - first.text.length)];
}

export function buildTranscript(entries: unknown[], budget: TranscriptBudget = DEFAULT_BUDGET): string {
	const lines = extractLines(entries, budget.perEntryChars);
	const users = lines.filter(line => line.kind === "user");
	const calls = lines.filter(line => line.kind === "call");
	const pinned = pinnedUsers(users, budget.pinnedChars);
	const recent = newestWithin(users.filter(line => !pinned.includes(line)), budget.userChars);
	const kept = [...pinned, ...recent, ...newestWithin(calls, budget.callChars)];
	kept.sort((a, b) => a.order - b.order || (a.kind === b.kind ? 0 : a.kind === "user" ? -1 : 1));
	const omitted = lines.length - kept.length;
	const body = kept.map(line => (line.kind === "user" ? `USER: ${line.text}` : `AGENT CALL: ${line.text}`)).join("\n");
	return omitted > 0 ? `[${omitted} older entries omitted]\n${body}` : body;
}
