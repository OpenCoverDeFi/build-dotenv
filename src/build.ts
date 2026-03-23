import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parse, stringify } from "envfile";

import { ConfigError, ExampleFileError, ValidationError } from "./errors.js";
import { logger } from "./logger.js";
import { classifyEntries } from "./parse.js";
import { fetchSsmValues } from "./ssm.js";
import { EnvType, type EnvEntry, type ResolvedConfig, type ResolvedEnvDef } from "./types.js";
import { validateEntries } from "./validate.js";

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
    const sorted = [...entries].sort((a, b) => a.key.localeCompare(b.key));
    const record = Object.fromEntries(sorted.map((e) => [e.key, e.value]));
    writeFileSync(join(dir, ".env"), stringify(record));
}

// ── Public API ──────────────────────────────────────────────────

export async function buildDotenv(config: ResolvedConfig, env: string, dir: string): Promise<void> {
    const envDef: ResolvedEnvDef | undefined = config.envs[env];
    if (!envDef) {
        throw new ConfigError(
            `Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`,
        );
    }

    const raw = readExampleFile(dir, env);
    const parsed = classifyEntries(raw, envDef.derived);
    const ssmEntries = await fetchSsmValues(config.product, parsed.ssmRefs);
    const entries = [...parsed.fileEntries, ...ssmEntries, ...parsed.derivedEntries];

    const validation = validateEntries(envDef.schema, entries);
    if (!validation.ok) {
        const { error } = validation;
        throw error.kind === "missing"
            ? new ExampleFileError(env, error.keys)
            : new ValidationError(env, error.issues);
    }

    const allEntries: EnvEntry[] = [...entries, { key: "PRODUCT", value: config.product, type: EnvType.CONFIG }];
    writeEnvFile(dir, allEntries);
    logger.info(`.env created for ${env} in ${dir}`);
}
