import { type ApprovalRequest, route } from "./route";
import type { Verdict } from "./verdict";

export interface GateConfig {
	humanOnlyTools: string[];
	protectedPaths: string[];
	maxConsecutiveDenials: number;
}

export interface GateState {
	consecutiveDenials: number;
}

export type Outcome =
	| { action: "human"; why: string }
	| { action: "approve"; verdict: Verdict }
	| { action: "deny"; verdict: Verdict }
	| { action: "ask"; verdict: Verdict; escalated: boolean }
	| { action: "degraded"; error: string };

export type Review = (request: ApprovalRequest) => Promise<Verdict>;

export async function decide(request: ApprovalRequest, config: GateConfig, state: GateState, review: Review, home?: string): Promise<Outcome> {
	const routed = route(request, config.humanOnlyTools, config.protectedPaths, home);
	if (routed.kind === "human") return { action: "human", why: routed.why };
	let verdict: Verdict;
	try {
		verdict = await review(request);
	} catch (error) {
		return { action: "degraded", error: error instanceof Error ? error.message : String(error) };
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
