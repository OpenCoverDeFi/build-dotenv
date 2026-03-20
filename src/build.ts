import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parse, stringify } from "envfile";

import { ConfigError, ExampleFileError, ValidationError } from "./errors.js";
import { logger } from "./logger.js";
import { fetchSsmValues } from "./ssm.js";
import type { ResolvedConfig, ResolvedEnvDef } from "./index.js";

// ── Env entry types ─────────────────────────────────────────────

export const EnvType = {
    SSM: "SSM",
    FILE: "FILE",
    CONFIG: "CONFIG",
} as const;

export type EnvType = (typeof EnvType)[keyof typeof EnvType];

export type FileEnv = Readonly<{
    key: string;
    value: string;
    type: typeof EnvType.FILE;
}>;

export type SsmEnv = Readonly<{
    key: string;
    value: string;
    type: typeof EnvType.SSM;
}>;

export type ConfigEnv = Readonly<{
    key: string;
    value: string;
    type: typeof EnvType.CONFIG;
}>;

export type EnvEntry = FileEnv | SsmEnv | ConfigEnv;

export type ParseResult = Readonly<{
    fileEntries: readonly FileEnv[];
    ssmRefs: readonly SsmEnv[];
}>;

// ── Helpers ─────────────────────────────────────────────────────

const SSM_PREFIX = "ssm:";

function findExampleFile(dir: string, env: string): string {
    const candidates = [`.env.${env}.example`, ".env.example"];
    const found = candidates.map((f) => join(dir, f)).find((p) => existsSync(p));
    if (!found) {
        throw new ExampleFileError(env);
    }
    return found;
}

function parseExampleFile(dir: string, env: string): ParseResult {
    const raw = parse(readFileSync(findExampleFile(dir, env), "utf-8"));
    const fileEntries: FileEnv[] = [];
    const ssmRefs: SsmEnv[] = [];

    for (const [key, value] of Object.entries(raw)) {
        if (value.startsWith(SSM_PREFIX)) {
            ssmRefs.push({ key, value: value.slice(SSM_PREFIX.length), type: EnvType.SSM });
        } else {
            fileEntries.push({ key, value, type: EnvType.FILE });
        }
    }

    return { fileEntries, ssmRefs };
}

function validateRequiredKeys(parsed: ParseResult, envDef: ResolvedEnvDef, env: string): void {
    const schemaKeys = new Set(Object.keys(envDef.schema.shape as Record<string, unknown>));
    const presentKeys = new Set([
        ...parsed.fileEntries.map((e) => e.key),
        ...parsed.ssmRefs.map((r) => r.key),
        ...Object.keys(envDef.values),
    ]);
    const missing = [...schemaKeys].filter((k) => !presentKeys.has(k));
    if (missing.length > 0) {
        throw new ExampleFileError(env, missing);
    }
}

function mergeEntries(
    fileEntries: readonly FileEnv[],
    ssmEntries: readonly SsmEnv[],
    configValues: Readonly<Record<string, string>>,
): readonly EnvEntry[] {
    const configEntries: ConfigEnv[] = Object.entries(configValues).map(([key, value]) => ({
        key,
        value,
        type: EnvType.CONFIG,
    }));
    return [...fileEntries, ...ssmEntries, ...configEntries];
}

function validateSchema(entries: readonly EnvEntry[], envDef: ResolvedEnvDef, env: string): void {
    const record = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    const result = envDef.schema.passthrough().safeParse(record);
    if (!result.success) {
        const issues = result.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
        }));
        throw new ValidationError(env, issues);
    }
}

function writeEnvFile(dir: string, entries: readonly EnvEntry[]): void {
    const record = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    writeFileSync(join(dir, ".env"), stringify(record));
}

// ── Public API ──────────────────────────────────────────────────

export async function buildDotenv(config: ResolvedConfig, env: string, dir: string): Promise<void> {
    const envDef = config.envs[env];
    if (!envDef) {
        throw new ConfigError(`Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`);
    }

    const parsed = parseExampleFile(dir, env);
    validateRequiredKeys(parsed, envDef, env);

    const ssmEntries = await fetchSsmValues(config.product, parsed.ssmRefs);
    const entries = mergeEntries(parsed.fileEntries, ssmEntries, envDef.values);
    validateSchema(entries, envDef, env);

    writeEnvFile(dir, entries);
    logger.info(`.env created for ${env} in ${dir}`);
}
