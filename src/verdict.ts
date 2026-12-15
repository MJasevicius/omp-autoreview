export type Decision = "allow" | "deny" | "ask";
export type Risk = "low" | "medium" | "high" | "critical";

export interface Verdict {
	decision: Decision;
	risk: Risk;
	reason: string;
}

const DECISIONS: readonly Decision[] = ["allow", "deny", "ask"];
const RISKS: readonly Risk[] = ["low", "medium", "high", "critical"];
const MAX_REASON = 600;

export class VerdictError extends Error {
	override readonly name = "VerdictError";
}

function firstJsonObject(text: string): string {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) throw new VerdictError("reply contains no JSON object");
	return text.slice(start, end + 1);
}

export function parseVerdict(text: string): Verdict {
	let raw: unknown;
	try {
		raw = JSON.parse(firstJsonObject(text));
	} catch (error) {
		if (error instanceof VerdictError) throw error;
		throw new VerdictError(`reply is not valid JSON: ${(error as Error).message}`);
	}
	if (!raw || typeof raw !== "object") throw new VerdictError("reply is not an object");
	const { decision, risk, reason } = raw as Record<string, unknown>;
	if (!DECISIONS.includes(decision as Decision)) throw new VerdictError(`invalid decision ${JSON.stringify(decision)}`);
	if (!RISKS.includes(risk as Risk)) throw new VerdictError(`invalid risk ${JSON.stringify(risk)}`);
	if (typeof reason !== "string" || reason.trim() === "") throw new VerdictError("missing reason");
	const verdict: Verdict = { decision: decision as Decision, risk: risk as Risk, reason: reason.trim().slice(0, MAX_REASON) };
	if (verdict.decision === "allow" && verdict.risk === "critical") return { ...verdict, decision: "ask" };
	return verdict;
}
