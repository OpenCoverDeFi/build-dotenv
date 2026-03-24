import type { ZodObject } from "zod";

import { logger } from "./logger.js";
import { ConfigError, ExampleFileError, ValidationError } from "./errors.js";
import { loadEnvInputs, writeEnv } from "./io.js";
import { fetchSsmValues } from "./ssm.js";
import {
    EnvType,
    SSM_PREFIX,
    type ConfigEnv,
    type Env,
    type FileEnv,
    type ResolvedConfig,
    type ResolvedEnvDef,
    type SsmEnv,
} from "./types.js";

// ── Types ──────────────────────────────────────────────────────

type EnvGroups = {
    readonly fileEnvs: readonly Env[];
    readonly ssmEnvs: readonly Env[];
    readonly derivedEnvs: readonly Env[];
    readonly productEnv: Env;
};

// ── Getters ────────────────────────────────────────────────────

function getEnvDef(config: ResolvedConfig, env: string): ResolvedEnvDef {
    const envDef = config.envs[env];

    if (!envDef) {
        throw new ConfigError(
            `Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`,
        );
    }

    return envDef;
}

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

// ── Warnings ───────────────────────────────────────────────────

function warnOverrides(groups: EnvGroups): void {
    const seen = new Set<string>();

    const warn = (items: readonly Env[], source: string): void => {
        items.forEach((item) => {
            if (seen.has(item.key)) {
                logger.warn(`${source} overrides existing key "${item.key}"`);
            }

            seen.add(item.key);
        });
    };

    warn(groups.fileEnvs, "file");
    warn(groups.ssmEnvs, "ssm");
    warn(groups.derivedEnvs, "derived");
    warn([groups.productEnv], "product");
}

// ── Errors ─────────────────────────────────────────────────────

function errorAwsProfile(product: string, env: string): void {
    const awsProfile = process.env["AWS_PROFILE"];

    if (!awsProfile) return;

    if (!awsProfile.startsWith(`${product}-`)) {
        throw new Error(`AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`);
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

async function resolveEnvValues(
    config: ResolvedConfig,
    env: string,
    example: Record<string, string>,
): Promise<readonly Env[]> {
    errorAwsProfile(config.product, env);

    const { schema, derived } = getEnvDef(config, env);
    const fileEnvs = getFileEnv(example);
    const ssmEnvs = await fetchSsmValues(config.product, getSsmRefs(example));
    const derivedEnvs = getDerivedEnv(derived);
    const productEnv: Env = { key: "PRODUCT", value: config.product, type: EnvType.CONFIG };

    warnOverrides({ fileEnvs, ssmEnvs, derivedEnvs, productEnv });

    const merged = [...fileEnvs, ...ssmEnvs, ...derivedEnvs, productEnv];

    errorMissingKeys(env, schema, merged);
    errorInvalidSchema(env, schema, merged);

    return merged;
}

export async function buildDotenv(env?: string): Promise<void> {
    const { env: resolvedEnv, dir, config, example } = await loadEnvInputs(env);
    const values = await resolveEnvValues(config, resolvedEnv, example);

    await writeEnv(dir, resolvedEnv, values);
}
