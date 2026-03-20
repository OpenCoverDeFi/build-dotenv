import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parse, stringify } from "envfile";

import { ConfigError, ExampleFileError, ValidationError } from "./errors.js";
import { logger } from "./logger.js";
import { classifyEntries, mergeEntries } from "./parse.js";
import { fetchSsmValues } from "./ssm.js";
import type { EnvEntry, ResolvedConfig, ResolvedEnvDef } from "./types.js";
import { checkMissingKeys, getRequiredKeys, validateRecord } from "./validate.js";

// ── File I/O ────────────────────────────────────────────────────

function findExampleFile(dir: string, env: string): string {
    const candidates = [`.env.${env}.example`, ".env.example"];
    const found = candidates.map((f) => join(dir, f)).find((p) => existsSync(p));
    if (!found) {
        throw new ExampleFileError(env);
    }
    return found;
}

function readExampleFile(dir: string, env: string): Record<string, string> {
    return parse(readFileSync(findExampleFile(dir, env), "utf-8"));
}

function writeEnvFile(dir: string, entries: readonly EnvEntry[]): void {
    const record = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    writeFileSync(join(dir, ".env"), stringify(record));
}

// ── Public API ──────────────────────────────────────────────────

export async function buildDotenv(config: ResolvedConfig, env: string, dir: string): Promise<Record<string, string>> {
    const envDef: ResolvedEnvDef | undefined = config.envs[env];
    if (!envDef) {
        throw new ConfigError(
            `Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`,
        );
    }

    const raw = readExampleFile(dir, env);
    const parsed = classifyEntries(raw);

    const requiredKeys = getRequiredKeys(envDef.schema);
    const presentKeys = [
        ...parsed.fileEntries.map((e) => e.key),
        ...parsed.ssmRefs.map((r) => r.key),
        ...Object.keys(envDef.values),
    ];
    const missing = checkMissingKeys(requiredKeys, presentKeys);
    if (missing.length > 0) {
        throw new ExampleFileError(env, missing);
    }

    const ssmEntries = await fetchSsmValues(config.product, parsed.ssmRefs);
    const entries = mergeEntries(parsed.fileEntries, ssmEntries, envDef.values);

    const record = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    const validation = validateRecord(envDef.schema, record);
    if (!validation.success) {
        throw new ValidationError(env, validation.issues);
    }

    writeEnvFile(dir, entries);
    logger.info(`.env created for ${env} in ${dir}`);
    return record;
}
