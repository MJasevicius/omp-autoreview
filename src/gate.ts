import type { Strictness } from "./config";
import { type ApprovalRequest, editsInsideCwd, type RuleId, route, strictRule } from "./route";
import { type Authorization, type Risk, type Verdict, VerdictError } from "./verdict";

export interface GateConfig {
	humanOnlyTools: string[];
	protectedPaths: string[];
	maxConsecutiveDenials: number;
	maxTotalDenials: number;
	relaxed: RuleId[];
	strictness: Strictness;
	cwd: string;
	approveLocalEdits: boolean;
}

export interface GateState {
	consecutiveDenials: number;
	totalDenials: number;
}

export type AskCause = "classifier" | "repeated denials" | "too many denials" | "strictness";

export type Outcome =
	| { action: "human"; why: string }
	| { action: "local"; why: string }
	| { action: "granted"; why: string }
	| { action: "approve"; verdict: Verdict }
	| { action: "deny"; verdict: Verdict }
	| { action: "ask"; verdict: Verdict; cause: AskCause }
	| { action: "degraded"; error: string; reply?: string };

export type Review = (request: ApprovalRequest) => Promise<Verdict>;

const ANY: readonly Authorization[] = ["explicit", "implied", "none"];
const SERVING: readonly Authorization[] = ["explicit", "implied"];
const EXPLICIT: readonly Authorization[] = ["explicit"];

export const AUTO_APPROVE: Record<Strictness, Record<Risk, readonly Authorization[]>> = {
	lenient: { low: ANY, medium: SERVING, high: SERVING, critical: [] },
	normal: { low: ANY, medium: SERVING, high: EXPLICIT, critical: [] },
	strict: { low: ANY, medium: EXPLICIT, high: [], critical: [] },
};

function effectiveRelaxed(config: GateConfig): RuleId[] {
	if (config.strictness === "strict") return [];
	return config.strictness === "lenient" ? [...config.relaxed, "git-commit"] : config.relaxed;
}

export async function decide(request: ApprovalRequest, config: GateConfig, state: GateState, review: Review, home?: string): Promise<Outcome> {
	const routed = route(request, config.humanOnlyTools, config.protectedPaths, home);
	if (routed.kind === "human") {
		const relaxed = effectiveRelaxed(config);
		if (routed.rules.length === 0 || !routed.rules.every(rule => relaxed.includes(rule))) return { action: "human", why: routed.why };
	}
	if (config.strictness === "strict") {
		const why = strictRule(request, config.cwd, home);
		if (why) return { action: "human", why };
	}
	if (config.approveLocalEdits && editsInsideCwd(request, config.cwd, home)) return { action: "local", why: "file edit inside the working directory" };
	let verdict: Verdict;
	try {
		verdict = await review(request);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return error instanceof VerdictError ? { action: "degraded", error: message, reply: error.reply } : { action: "degraded", error: message };
	}
	switch (verdict.decision) {
		case "allow":
			state.consecutiveDenials = 0;
			if (!AUTO_APPROVE[config.strictness][verdict.risk].includes(verdict.authorization)) return { action: "ask", verdict, cause: "strictness" };
			return { action: "approve", verdict };
		case "ask":
			state.consecutiveDenials = 0;
			return { action: "ask", verdict, cause: "classifier" };
		case "deny":
			state.consecutiveDenials += 1;
			state.totalDenials += 1;
			if (state.consecutiveDenials >= config.maxConsecutiveDenials) {
				state.consecutiveDenials = 0;
				return { action: "ask", verdict, cause: "repeated denials" };
			}
			if (state.totalDenials >= config.maxTotalDenials) {
				state.totalDenials = 0;
				return { action: "ask", verdict, cause: "too many denials" };
			}
			return { action: "deny", verdict };
	}
}
