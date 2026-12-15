import { type ApprovalRequest, type RuleId, route } from "./route";
import { type Verdict, VerdictError } from "./verdict";

export interface GateConfig {
	humanOnlyTools: string[];
	protectedPaths: string[];
	maxConsecutiveDenials: number;
	relaxed: RuleId[];
}

export interface GateState {
	consecutiveDenials: number;
}

export type Outcome =
	| { action: "human"; why: string }
	| { action: "approve"; verdict: Verdict }
	| { action: "deny"; verdict: Verdict }
	| { action: "ask"; verdict: Verdict; escalated: boolean }
	| { action: "degraded"; error: string; reply?: string };

export type Review = (request: ApprovalRequest) => Promise<Verdict>;

export async function decide(request: ApprovalRequest, config: GateConfig, state: GateState, review: Review, home?: string): Promise<Outcome> {
	const routed = route(request, config.humanOnlyTools, config.protectedPaths, home);
	if (routed.kind === "human") {
		const relaxed = routed.rules.length > 0 && routed.rules.every(rule => config.relaxed.includes(rule));
		if (!relaxed) return { action: "human", why: routed.why };
	}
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
			return { action: "approve", verdict };
		case "ask":
			state.consecutiveDenials = 0;
			return { action: "ask", verdict, escalated: false };
		case "deny":
			state.consecutiveDenials += 1;
			if (state.consecutiveDenials >= config.maxConsecutiveDenials) {
				state.consecutiveDenials = 0;
				return { action: "ask", verdict, escalated: true };
			}
			return { action: "deny", verdict };
	}
}
