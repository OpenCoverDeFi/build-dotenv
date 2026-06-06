import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse, stringify } from "envfile";
import type { ZodObject } from "zod";

import { logger } from "./logger.js";
import { BuildDotenvError } from "./errors.js";
import { fetchSsmValues } from "./ssm.js";
import { SSM_PREFIX, type EnvConfig, type EnvVar, type ResolvedConfig } from "./types.js";

type EnvRecord = Readonly<Record<string, string>>;

function assertProductName(product: string): void {
    if (!/^[a-z0-9]+$/.test(product)) {
        throw new BuildDotenvError(
            `Invalid config: Invalid product name: "${product}" (must be lowercase alphanumeric)`,
        );
    }
}

function assertAwsProfile(product: string, env: string, awsProfile: string | undefined): void {
    if (!awsProfile) {
        return;
    }

    if (!awsProfile.startsWith(`${product}-`)) {
        throw new BuildDotenvError(
            `Invalid config: AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`,
        );
    }

    if (!awsProfile.endsWith(`-${env}`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`);
    }
}

function assertRequiredKeys(env: string, schema: ZodObject, record: EnvRecord): void {
    const missing = Object.keys(schema.shape).filter(
        (key) => !(schema.shape[key] as { isOptional: () => boolean }).isOptional() && !(key in record),
    );

    if (missing.length > 0) {
        throw new BuildDotenvError(`Keys missing in .env.${env}.example: ${missing.join(", ")}`);
    }
}

function assertSchema(env: string, schema: ZodObject, record: EnvRecord): void {
    const result = schema.loose().safeParse(record);

    if (result.success) {
        return;
    }

    const detail = result.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`).join("\n");

    throw new BuildDotenvError(`Validation failed for env "${env}":\n${detail}`);
}

function warnDuplicateKeys(
    layers: readonly {
        readonly source: string;
        readonly keys: readonly string[];
    }[],
): void {
    layers
        .flatMap((layer) => layer.keys.map((key) => [key, layer.source] as const))
        .reduce<Record<string, string>>((seen, [key, source]) => {
            const previous = seen[key];

            if (previous) {
                logger.warn(`${source} overrides key "${key}" (from ${previous})`);
            }

            return { ...seen, [key]: source };
        }, {});
}

async function readConfig(dir: string): Promise<ResolvedConfig> {
    const configPath = path.resolve(dir, "env.config.mjs");

    const mod: unknown = await import(pathToFileURL(configPath).href);

    if (!mod || typeof mod !== "object" || !("default" in mod)) {
        throw new BuildDotenvError(`Config file must have a default export: ${configPath}`);
    }

    return (mod as { default: ResolvedConfig }).default;
}

async function readExample(dir: string, env: string): Promise<Record<string, string>> {
    const candidates = [`.env.${env}.example`, ".env.example"];

    for (const candidate of candidates) {
        const filePath = path.join(dir, candidate);

        try {
            return parse(await readFile(filePath, "utf8"));
        } catch (error) {
            const err = error as NodeJS.ErrnoException;

            if (err.code !== "ENOENT") {
                throw err;
            }
        }
    }

    throw new BuildDotenvError(`Example file not found for env "${env}"`);
}

function splitExampleVars(example: Record<string, string>): {
    readonly fileEnvs: readonly EnvVar[];
    readonly ssmRefs: readonly EnvVar[];
} {
    return Object.entries(example).reduce<{
        fileEnvs: readonly EnvVar[];
        ssmRefs: readonly EnvVar[];
    }>(
        (acc, [key, value]) =>
            value.startsWith(SSM_PREFIX)
                ? { ...acc, ssmRefs: [...acc.ssmRefs, [key, value.slice(SSM_PREFIX.length)]] }
                : { ...acc, fileEnvs: [...acc.fileEnvs, [key, value]] },
        { fileEnvs: [], ssmRefs: [] },
    );
}

async function writeEnv(dir: string, env: string, vars: readonly EnvVar[]): Promise<void> {
    const envPath = path.join(dir, ".env");

    const record = Object.fromEntries([...vars].toSorted(([a], [b]) => a.localeCompare(b)));

    await writeFile(envPath, stringify(record), {
        mode: 0o600,
    });

    await chmod(envPath, 0o600);

    logger.info(`.env created for ${env} in ${dir}`);
}

export function defineEnvSchema(config: EnvConfig): ResolvedConfig {
    assertProductName(config.product);

    return {
        product: config.product,
        envs: config.envs,
    };
}

async function buildEnv(envArg?: string): Promise<void> {
    const env = envArg && envArg.length > 0 ? envArg : (process.env["NODE_ENV"] ?? "dev");

    const dir = process.cwd();

    const config = await readConfig(dir);

    const envDef = config.envs[env];

    if (!envDef) {
        throw new BuildDotenvError(
            `Invalid config: Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(
                ", ",
            )}`,
        );
    }

    const example = await readExample(dir, env);
    const derived = envDef.derived ?? {};

    warnDuplicateKeys([
        {
            source: "example",
            keys: Object.keys(example),
        },
        {
            source: "derived",
            keys: Object.keys(derived),
        },
        {
            source: "product",
            keys: ["PRODUCT"],
        },
    ]);

    const { fileEnvs, ssmRefs } = splitExampleVars(example);

    assertAwsProfile(config.product, env, process.env["AWS_PROFILE"]);

    const ssmEnvs = await fetchSsmValues(config.product, ssmRefs);

    const vars: EnvVar[] = [...fileEnvs, ...ssmEnvs, ...Object.entries(derived), ["PRODUCT", config.product]];

    const record = Object.fromEntries(vars);

    assertRequiredKeys(env, envDef.schema, record);
    assertSchema(env, envDef.schema, record);

    await writeEnv(dir, env, vars);
}

export const Env = {
    build: buildEnv,
};
