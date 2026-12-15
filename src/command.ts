export interface Subcommand {
	label: string;
	value: string;
	description: string;
}

export const SUBCOMMANDS: readonly Subcommand[] = [
	{ label: "status", value: "status", description: "Show state, model, timeout and audit path" },
	{ label: "on", value: "on", description: "Resume answering approval prompts" },
	{ label: "off", value: "off", description: "Stop answering approval prompts for this session" },
	{ label: "model", value: "model", description: "Pick the classifier model, or set it with model <provider/id>" },
	{ label: "usage", value: "usage", description: "Classifier tokens and estimated cost" },
	{ label: "memory", value: "memory", description: "List the preferences the classifier remembers" },
	{ label: "forget", value: "forget", description: "Remove a remembered preference: forget <id>" },
	{ label: "retention", value: "retention", description: "Show or set audit log retention: retention <days>" },
];

export function completeSubcommand(prefix: string): Subcommand[] {
	if (/\s/.test(prefix)) return [];
	return SUBCOMMANDS.filter(sub => sub.value.startsWith(prefix));
}
