import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Config {
	model: string;
	timeoutMs: number;
	maxConsecutiveDenials: number;
	humanOnlyTools: string[];
	protectedPaths: string[];
	trusted: string[];
	extraPolicy: string;
	auditPath: string;
}

const HOME = homedir();

export const CONFIG_PATH = process.env.OMP_AUTOREVIEW_CONFIG || join(HOME, ".omp/agent/autoreview.json");

export const DEFAULT_CONFIG: Config = {
	model: "anthropic/claude-sonnet-5",
	timeoutMs: 15_000,
	maxConsecutiveDenials: 3,
	humanOnlyTools: ["delete", "move"],
	protectedPaths: [join(HOME, ".claude")],
	trusted: [],
	extraPolicy: "",
	auditPath: join(HOME, ".local/state/omp-autoreview/audit.jsonl"),
};

export interface LoadedConfig {
	config: Config;
	warnings: string[];
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === "string");
}

export function mergeConfig(raw: unknown): LoadedConfig {
	const warnings: string[] = [];
	const config: Config = { ...DEFAULT_CONFIG };
	if (raw === undefined) return { config, warnings };
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { config, warnings: ["config is not a JSON object; using defaults"] };
	}
	const source = raw as Record<string, unknown>;
	for (const [key, value] of Object.entries(source)) {
		switch (key) {
			case "model":
			case "extraPolicy":
			case "auditPath":
				if (typeof value === "string") config[key] = value;
				else warnings.push(`${key} must be a string`);
				break;
			case "timeoutMs":
			case "maxConsecutiveDenials":
				if (typeof value === "number" && Number.isInteger(value) && value > 0) config[key] = value;
				else warnings.push(`${key} must be a positive integer`);
				break;
			case "humanOnlyTools":
			case "protectedPaths":
			case "trusted":
				if (isStringArray(value)) config[key] = [...DEFAULT_CONFIG[key], ...value];
				else warnings.push(`${key} must be an array of strings`);
				break;
			default:
				warnings.push(`unknown key ${key}`);
		}
	}
	return { config, warnings };
}

export function loadConfig(path = CONFIG_PATH): LoadedConfig {
	if (!existsSync(path)) return mergeConfig(undefined);
	try {
		return mergeConfig(JSON.parse(readFileSync(path, "utf8")));
	} catch (error) {
		return { config: { ...DEFAULT_CONFIG }, warnings: [`cannot read ${path}: ${(error as Error).message}; using defaults`] };
	}
}
