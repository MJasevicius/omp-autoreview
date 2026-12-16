import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const STRICTNESS_LEVELS = ["lenient", "normal", "strict"] as const;
export type Strictness = (typeof STRICTNESS_LEVELS)[number];

export interface Config {
	enabled: boolean;
	strictness: Strictness;
	model: string;
	timeoutMs: number;
	maxConsecutiveDenials: number;
	maxTotalDenials: number;
	humanOnlyTools: string[];
	protectedPaths: string[];
	trusted: string[];
	extraPolicy: string;
	auditPath: string;
	auditRetentionDays: number;
}

export type Setting = Pick<Config, "model" | "auditRetentionDays" | "strictness">;

const HOME = homedir();

export const CONFIG_PATH = process.env.OMP_AUTOREVIEW_CONFIG || join(HOME, ".omp/agent/autoreview.json");
export const MEMORY_PATH = join(dirname(CONFIG_PATH), "autoreview-memory.json");

export const DEFAULT_CONFIG: Config = {
	enabled: true,
	strictness: "normal",
	model: "anthropic/claude-sonnet-5",
	timeoutMs: 15_000,
	maxConsecutiveDenials: 3,
	maxTotalDenials: 20,
	humanOnlyTools: ["delete", "move"],
	protectedPaths: [join(HOME, ".claude"), CONFIG_PATH, MEMORY_PATH],
	trusted: [],
	extraPolicy: "",
	auditPath: join(HOME, ".local/state/omp-autoreview/audit.jsonl"),
	auditRetentionDays: 90,
};

export interface LoadedConfig {
	config: Config;
	warnings: string[];
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === "string");
}

export function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function isStrictness(value: unknown): value is Strictness {
	return STRICTNESS_LEVELS.includes(value as Strictness);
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
			case "enabled":
				if (typeof value === "boolean") config.enabled = value;
				else warnings.push("enabled must be true or false");
				break;
			case "strictness":
				if (isStrictness(value)) config.strictness = value;
				else warnings.push(`strictness must be one of ${STRICTNESS_LEVELS.join(", ")}`);
				break;
			case "model":
			case "extraPolicy":
			case "auditPath":
				if (typeof value === "string") config[key] = value;
				else warnings.push(`${key} must be a string`);
				break;
			case "timeoutMs":
			case "maxConsecutiveDenials":
			case "maxTotalDenials":
			case "auditRetentionDays":
				if (isPositiveInteger(value)) config[key] = value;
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

export function saveSetting<K extends keyof Setting>(key: K, value: Setting[K], path = CONFIG_PATH): string | undefined {
	try {
		let raw: Record<string, unknown> = {};
		if (existsSync(path)) {
			const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return `${path} is not a JSON object`;
			raw = parsed as Record<string, unknown>;
		}
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `${JSON.stringify({ ...raw, [key]: value }, null, "\t")}\n`);
		return undefined;
	} catch (error) {
		return (error as Error).message;
	}
}

export function loadConfig(path = CONFIG_PATH): LoadedConfig {
	if (!existsSync(path)) return mergeConfig(undefined);
	try {
		return mergeConfig(JSON.parse(readFileSync(path, "utf8")));
	} catch (error) {
		return { config: { ...DEFAULT_CONFIG }, warnings: [`cannot read ${path}: ${(error as Error).message}; using defaults`] };
	}
}
