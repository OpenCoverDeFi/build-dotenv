import type { ZodObject } from "zod";

import { logger } from "./logger.js";
import { ConfigError, ExampleFileError, ValidationError } from "./errors.js";
import { loadEnvInputs, writeEnv } from "./io.js";
import { fetchSsmValues } from "./ssm.js";
import { EnvType, SSM_PREFIX, type ConfigEnv, type Env, type FileEnv, type SsmEnv } from "./types.js";

// ── Getters ────────────────────────────────────────────────────

function getFileEnv(raw: Record<string, string>): readonly FileEnv[] {
    return Object.entries(raw)
        .filter(([, value]) => !value.startsWith(SSM_PREFIX))
        .map(([key, value]) => ({ key, value, type: EnvType.FILE }));
}

function getSsmRefs(raw: Record<string, string>): readonly SsmEnv[] {
    return Object.entries(raw)
        .filter(([, value]) => value.startsWith(SSM_PREFIX))
        .map(([key, value]) => ({ key, value: value.slice(SSM_PREFIX.length), type: EnvType.SSM }));
}

function getDerivedEnv(derived: Readonly<Record<string, string>> = {}): readonly ConfigEnv[] {
    return Object.entries(derived).map(([key, value]) => ({
        key,
        value,
        type: EnvType.CONFIG,
    }));
}

// ── Warnings ────────────────────────────────────────────────────

type KeyLayer = { readonly source: string; readonly keys: readonly string[] };

function warnDuplicateKeys(layers: readonly KeyLayer[]): void {
    layers.reduce<Record<string, string>>(
        (seen, layer) =>
            layer.keys.reduce((acc, key) => {
                const prev = acc[key];

                if (prev) {
                    logger.warn(`${layer.source} overrides key "${key}" (from ${prev})`);
                }

                return { ...acc, [key]: layer.source };
            }, seen),
        {},
    );
}

// ── Errors ─────────────────────────────────────────────────────

export function errorAwsProfile(product: string, env: string): void {
    const awsProfile = process.env["AWS_PROFILE"];

    if (!awsProfile) return;

    if (!awsProfile.startsWith(`${product}-`)) {
        throw new ConfigError(
            `AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`,
        );
    }

    if (!awsProfile.endsWith(`-${env}`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`);
    }
}

function errorMissingKeys(env: string, schema: ZodObject, merged: readonly Env[]): void {
    const present = new Set(merged.map((e) => e.key));
    const missing = Object.keys(schema.shape).filter(
        (key) => !(schema.shape[key] as { isOptional: () => boolean }).isOptional() && !present.has(key),
    );

    if (missing.length > 0) {
        throw new ExampleFileError(env, missing);
    }
}

function errorInvalidSchema(env: string, schema: ZodObject, merged: readonly Env[]): void {
    const record = Object.fromEntries(merged.map((e) => [e.key, e.value]));
    const result = schema.loose().safeParse(record);

    if (!result.success) {
        const issues = result.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
        }));

        throw new ValidationError(env, issues);
    }
}

// ── Build ──────────────────────────────────────────────────────

export async function buildDotenv(env?: string): Promise<void> {
    const { env: resolvedEnv, dir, config, example } = await loadEnvInputs(env);
    const envDef = config.envs[resolvedEnv];

    if (!envDef) {
        throw new ConfigError(
            `Environment "${resolvedEnv}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`,
        );
    }

    warnDuplicateKeys([
        { source: "example", keys: Object.keys(example) },
        { source: "derived", keys: Object.keys(envDef.derived ?? {}) },
        { source: "product", keys: ["PRODUCT"] },
    ]);

    errorAwsProfile(config.product, resolvedEnv);

    const { schema, derived } = envDef;
    const fileEnvs = getFileEnv(example);
    const derivedEnvs = getDerivedEnv(derived);
    const productEnv: Env = { key: "PRODUCT", value: config.product, type: EnvType.CONFIG };
    const ssmEnvs = await fetchSsmValues(config.product, getSsmRefs(example));
    const merged = [...fileEnvs, ...ssmEnvs, ...derivedEnvs, productEnv];

    errorMissingKeys(resolvedEnv, schema, merged);
    errorInvalidSchema(resolvedEnv, schema, merged);

    await writeEnv(dir, resolvedEnv, merged);
}
