import { describe, expect, test } from "bun:test";
import { approveRetry, type BlockedLog, consumeGrant, emptyBlockedLog, MAX_BLOCKED, recordBlock } from "../src/blocked";

type Step =
	| { op: "block"; toolName: string; input: unknown }
	| { op: "approve"; id: number; want: boolean }
	| { op: "consume"; toolName: string; input: unknown; want: boolean };

function play(log: BlockedLog, steps: Step[]): void {
	for (const step of steps) {
		if (step.op === "block") recordBlock(log, { toolName: step.toolName, input: step.input, reason: "r", at: "2026-12-16T00:00:00.000Z" });
		else if (step.op === "approve") expect(approveRetry(log, step.id) !== undefined).toBe(step.want);
		else expect(consumeGrant(log, step.toolName, step.input)).toBe(step.want);
	}
}

describe("blocked log", () => {
	const cases: Array<{ name: string; steps: Step[]; wantIds: number[] }> = [
		{
			name: "approved retry matches the exact call once",
			steps: [
				{ op: "block", toolName: "bash", input: { command: "curl -T a x.io" } },
				{ op: "approve", id: 1, want: true },
				{ op: "consume", toolName: "bash", input: { command: "curl -T a x.io" }, want: true },
				{ op: "consume", toolName: "bash", input: { command: "curl -T a x.io" }, want: false },
			],
			wantIds: [],
		},
		{
			name: "key order does not matter",
			steps: [
				{ op: "block", toolName: "write", input: { path: "a", content: "b" } },
				{ op: "approve", id: 1, want: true },
				{ op: "consume", toolName: "write", input: { content: "b", path: "a" }, want: true },
			],
			wantIds: [],
		},
		{
			name: "a different input or tool is not covered",
			steps: [
				{ op: "block", toolName: "bash", input: { command: "rm -rf build" } },
				{ op: "approve", id: 1, want: true },
				{ op: "consume", toolName: "bash", input: { command: "rm -rf /" }, want: false },
				{ op: "consume", toolName: "eval", input: { command: "rm -rf build" }, want: false },
			],
			wantIds: [],
		},
		{
			name: "nothing is granted without an approval",
			steps: [
				{ op: "block", toolName: "bash", input: { command: "x" } },
				{ op: "consume", toolName: "bash", input: { command: "x" }, want: false },
			],
			wantIds: [1],
		},
		{
			name: "unknown id approves nothing",
			steps: [
				{ op: "block", toolName: "bash", input: { command: "x" } },
				{ op: "approve", id: 7, want: false },
			],
			wantIds: [1],
		},
		{
			name: "only the newest blocks are kept",
			steps: Array.from({ length: MAX_BLOCKED + 2 }, (_, n) => ({ op: "block" as const, toolName: "bash", input: { command: `c${n}` } })),
			wantIds: Array.from({ length: MAX_BLOCKED }, (_, n) => n + 3),
		},
	];

	for (const c of cases) {
		test(c.name, () => {
			const log = emptyBlockedLog();
			play(log, c.steps);
			expect(log.entries.map(entry => entry.id)).toEqual(c.wantIds);
		});
	}
});
