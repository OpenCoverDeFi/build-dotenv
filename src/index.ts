import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "envfile";

import { logger } from "./logger.js";
import { fetchSsmValues } from "./ssm.js";
import type { ResolvedConfig, ResolvedEnvDef } from "./schema.js";
import { writeEnvFile } from "./writer.js";

export { defineConfig } from "./schema.js";
export type { EnvConfig, ResolvedConfig, EnvDef, ResolvedEnvDef } from "./schema.js";
export type { EnvEntry } from "./writer.js";
export type { SsmMapping, SsmParam } from "./ssm.js";

const SSM_PREFIX = "ssm:";

function findExampleFile(dir: string, env: string): string {
    const candidates = [`.env.${env}.example`, ".env.example"];
    const found = candidates.map((f) => join(dir, f)).find((p) => existsSync(p));
    if (!found) {
        throw new Error(`Example file not found in ${dir} (tried ${candidates.join(", ")})`);
    }
    return found;
}

function readExampleFile(dir: string, env: string): Record<string, string> {
    return parse(readFileSync(findExampleFile(dir, env), "utf-8"));
}

function schemaKeysOf(envDef: ResolvedEnvDef): Set<string> {
    return new Set(Object.keys(envDef.schema.shape as Record<string, unknown>));
}

function validateKeyMatch(parsed: Record<string, string>, schemaKeys: Set<string>, env: string): void {
    const fileKeys = new Set(Object.keys(parsed));

    const errors = [
        ...[...schemaKeys].filter((k) => !fileKeys.has(k)).map((k) => `missing in example file: ${k}`),
        ...[...fileKeys].filter((k) => !schemaKeys.has(k)).map((k) => `extra in example file: ${k}`),
    ];

    if (errors.length > 0) {
        throw new Error(`Key mismatch between schema and .env.${env}.example: ${errors.join("; ")}`);
    }
}

function extractSsmMappings(parsed: Record<string, string>) {
    const ssmEntries = Object.entries(parsed).filter(([, value]) => value.startsWith(SSM_PREFIX));

    return {
        ssmKeys: new Set(ssmEntries.map(([key]) => key)),
        mappings: ssmEntries.map(([envKey, value]) => ({
            envKey,
            paramName: value.slice(SSM_PREFIX.length),
        })),
    };
}

export async function buildDotenv(config: ResolvedConfig, env: string, dir: string): Promise<void> {
    const envDef = config.envs[env];
    if (!envDef) {
        throw new Error(`Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`);
    }

    const parsed = readExampleFile(dir, env);
    const schemaKeys = schemaKeysOf(envDef);
    validateKeyMatch(parsed, schemaKeys, env);

    const { ssmKeys, mappings } = extractSsmMappings(parsed);

    const ssmValues = mappings.length > 0 ? await fetchSsmValues(config.product, mappings) : [];
    const resolved: Record<string, string> = {
        ...parsed,
        ...Object.fromEntries(ssmValues.map((p) => [p.key, p.value])),
    };

    const result = envDef.schema.safeParse(resolved);
    if (!result.success) {
        const issues = result.error.issues
            .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
            .join("\n");
        throw new Error(`Validation failed for env "${env}":\n${issues}`);
    }

    const entries = Object.entries(resolved).map(([key, value]) => ({
        key,
        value,
        source: (ssmKeys.has(key) ? "ssm" : "file") as "ssm" | "file",
    }));

    writeEnvFile(dir, entries);
    logger.info(`.env created for ${env} in ${dir}`);
}
