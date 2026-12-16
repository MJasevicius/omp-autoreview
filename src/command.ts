import { STRICTNESS_LEVELS, type Strictness } from "./config";

export interface Subcommand {
	label: string;
	value: string;
	description: string;
}

export const SUBCOMMANDS: readonly Subcommand[] = [
	{ label: "status", value: "status", description: "Show state, model, timeout and audit path" },
	{ label: "on", value: "on", description: "Resume answering approval prompts" },
	{ label: "off", value: "off", description: "Stop answering approval prompts for this session" },
	{ label: "blocked", value: "blocked", description: "Recently blocked calls: approve one so the agent may retry it" },
	{ label: "model", value: "model", description: "Pick the classifier model, or set it with model <provider/id>" },
	{ label: "usage", value: "usage", description: "Classifier tokens and estimated cost" },
	{ label: "memory", value: "memory", description: "List the preferences the classifier remembers" },
	{ label: "forget", value: "forget", description: "Remove a remembered preference: forget <id>" },
	{ label: "retention", value: "retention", description: "Show or set audit log retention: retention <days>" },
	{ label: "strictness", value: "strictness", description: "Show or set how much the classifier may approve: lenient, normal or strict" },
];

const LEVEL_DESCRIPTIONS: Record<Strictness, string> = {
	lenient: "Approve more on the classifier's judgement; commits go to the classifier",
	normal: "Default balance",
	strict: "Approve only clearly requested work; more actions always ask you",
};

const STRICTNESS_ARGUMENT = /^strictness\s+(\S*)$/;

export function completeSubcommand(prefix: string): Subcommand[] {
	const level = STRICTNESS_ARGUMENT.exec(prefix);
	if (level) {
		return STRICTNESS_LEVELS.filter(name => name.startsWith(level[1] as string)).map(name => ({
			label: name,
			value: `strictness ${name}`,
			description: LEVEL_DESCRIPTIONS[name],
		}));
	}
	if (/\s/.test(prefix)) return [];
	return SUBCOMMANDS.filter(sub => sub.value.startsWith(prefix));
}
