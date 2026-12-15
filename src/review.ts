import { completeSimple } from "@oh-my-pi/pi-ai";
import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { Config } from "./config";
import { buildSystemPrompt } from "./policy";
import type { ApprovalRequest } from "./route";
import { buildTranscript, clip } from "./transcript";
import { fromReply, type ReviewUsage } from "./usage";
import { parseVerdict, type Verdict, VerdictError } from "./verdict";

const ACTION_STRING_CHARS = 4_000;
const MAX_OUTPUT_TOKENS = 1_024;
const PARSE_ATTEMPTS = 2;

function clipStrings(value: unknown): unknown {
	if (typeof value === "string") return clip(value, ACTION_STRING_CHARS);
	if (Array.isArray(value)) return value.map(clipStrings);
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipStrings(item)]));
	return value;
}

export function buildUserPrompt(transcript: string, request: ApprovalRequest, cwd: string): string {
	const action = JSON.stringify({ tool: request.toolName, cwd, input: clipStrings(request.input) }, null, 1);
	return `<transcript>\n${transcript || "(empty)"}\n</transcript>\n\n<action>\n${action}\n</action>\n\nDecide for <action> only.`;
}

export async function review(
	ctx: ExtensionContext,
	config: Config,
	request: ApprovalRequest,
	signal: AbortSignal,
	onUsage: (usage: ReviewUsage) => void,
	preferences: string[],
): Promise<Verdict> {
	const model = ctx.models.resolve(config.model);
	if (!model) throw new Error(`classifier model ${config.model} is not available`);
	const apiKey = await ctx.modelRegistry.getApiKey(model);
	if (!apiKey) throw new Error(`no credentials for ${config.model}`);
	const context = {
		systemPrompt: buildSystemPrompt(config.trusted, config.extraPolicy, preferences, config.strictness),
		messages: [{ role: "user" as const, content: buildUserPrompt(buildTranscript(ctx.sessionManager.getBranch()), request, ctx.cwd), timestamp: Date.now() }],
	};
	for (let attempt = 1; ; attempt++) {
		const reply = await completeSimple(model, context, { apiKey, maxTokens: MAX_OUTPUT_TOKENS, disableReasoning: true, signal });
		const usage = reply.usage ? fromReply(reply.usage) : undefined;
		if (usage) onUsage(usage);
		if (signal.aborted) throw new Error(`classifier timed out after ${config.timeoutMs} ms`);
		if (reply.stopReason === "error" || reply.stopReason === "aborted") {
			throw new Error(`classifier request failed: ${reply.errorMessage ?? reply.stopReason}`);
		}
		if (reply.stopReason === "length") throw new Error(`classifier reply truncated at ${MAX_OUTPUT_TOKENS} tokens`);
		const text = reply.content.map(block => (block.type === "text" ? block.text : "")).join("");
		try {
			return parseVerdict(text);
		} catch (error) {
			if (!(error instanceof VerdictError) || attempt >= PARSE_ATTEMPTS) throw error;
		}
	}
}
