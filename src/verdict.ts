export type Decision = "allow" | "deny" | "ask";
export type Risk = "low" | "medium" | "high" | "critical";
export type Authorization = "explicit" | "implied" | "none";

export interface Verdict {
	decision: Decision;
	risk: Risk;
	authorization: Authorization;
	reason: string;
}

const DECISIONS: readonly Decision[] = ["allow", "deny", "ask"];
const RISKS: readonly Risk[] = ["low", "medium", "high", "critical"];
const AUTHORIZATIONS: readonly Authorization[] = ["explicit", "implied", "none"];
const MAX_REASON = 600;
const MAX_LOGGED_REPLY = 500;

export class VerdictError extends Error {
	override readonly name = "VerdictError";
	readonly reply: string;

	constructor(message: string, reply: string) {
		super(message);
		this.reply = reply.slice(0, MAX_LOGGED_REPLY);
	}
}

function firstJsonObject(text: string): string {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) throw new VerdictError("reply contains no JSON object", text);
	return text.slice(start, end + 1);
}

export function parseVerdict(text: string): Verdict {
	let raw: unknown;
	try {
		raw = JSON.parse(firstJsonObject(text));
	} catch (error) {
		if (error instanceof VerdictError) throw error;
		throw new VerdictError(`reply is not valid JSON: ${(error as Error).message}`, text);
	}
	if (!raw || typeof raw !== "object") throw new VerdictError("reply is not an object", text);
	const { decision, risk, authorization, reason } = raw as Record<string, unknown>;
	if (!DECISIONS.includes(decision as Decision)) throw new VerdictError(`invalid decision ${JSON.stringify(decision)}`, text);
	if (!RISKS.includes(risk as Risk)) throw new VerdictError(`invalid risk ${JSON.stringify(risk)}`, text);
	if (!AUTHORIZATIONS.includes(authorization as Authorization)) throw new VerdictError(`invalid authorization ${JSON.stringify(authorization)}`, text);
	if (typeof reason !== "string" || reason.trim() === "") throw new VerdictError("missing reason", text);
	const verdict: Verdict = {
		decision: decision as Decision,
		risk: risk as Risk,
		authorization: authorization as Authorization,
		reason: reason.trim().slice(0, MAX_REASON),
	};
	if (verdict.decision === "allow" && verdict.risk === "critical") return { ...verdict, decision: "ask" };
	return verdict;
}
