import { chmod, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse, stringify } from "envfile";
import type { ZodObject } from "zod";

import { logger } from "./logger.js";
import { BuildDotenvError } from "./errors.js";
import { fetchSsmValues } from "./ssm.js";
import { SSM_PREFIX, type EnvConfig, type EnvVar, type ResolvedConfig, type ResolvedEnvDef } from "./types.js";

type EnvRecord = Readonly<Record<string, string>>;

type EnvInputs = {
    readonly config: ResolvedConfig;
    readonly example: Record<string, string>;
};

// ── Validation ─────────────────────────────────────────────────

const inputValidation = {
    config: {
        productName: (product: string): void => {
            if (!/^[a-z0-9]+$/.test(product)) {
                throw new BuildDotenvError(
                    `Invalid config: Invalid product name: "${product}" (must be lowercase alphanumeric)`,
                );
            }
        },
        defaultExport: (mod: unknown, configPath: string): ResolvedConfig => {
            if (!mod || typeof mod !== "object" || !("default" in mod)) {
                throw new Error(`Config file must have a default export: ${configPath}`);
            }

            return (mod as { default: ResolvedConfig }).default;
        },
        environmentExists: (env: string, config: ResolvedConfig): ResolvedEnvDef => {
            const envDef = config.envs[env];

            if (!envDef) {
                throw new BuildDotenvError(
                    `Invalid config: Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`,
                );
            }

            return envDef;
        },
    },
    runtime: {
        awsProfile: (product: string, env: string, awsProfile: string | undefined): void => {
            if (!awsProfile) return;

            if (!awsProfile.startsWith(`${product}-`)) {
                throw new BuildDotenvError(
                    `Invalid config: AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`,
                );
            }

            if (!awsProfile.endsWith(`-${env}`)) {
                logger.warn(`AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`);
            }
        },
    },
    env: {
        exampleFileExists: (env: string, found: string | undefined): string => {
            if (!found) {
                throw new BuildDotenvError(`Example file not found for env "${env}"`);
            }

            return found;
        },
        duplicateKeys: (layers: readonly { readonly source: string; readonly keys: readonly string[] }[]): void => {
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
        },
        requiredKeys: (env: string, schema: ZodObject, record: EnvRecord): void => {
            const missing = Object.keys(schema.shape).filter(
                (key) => !(schema.shape[key] as { isOptional: () => boolean }).isOptional() && !(key in record),
            );

            if (missing.length > 0) {
                throw new BuildDotenvError(`Keys missing in .env.${env}.example: ${missing.join(", ")}`);
            }
        },
        schema: (env: string, schema: ZodObject, record: EnvRecord): void => {
            const result = schema.loose().safeParse(record);

            if (!result.success) {
                const issues = result.error.issues.map((issue) => ({
                    path: issue.path.join("."),
                    message: issue.message,
                }));

                const detail = issues.map((issue) => `  ${issue.path}: ${issue.message}`).join("\n");

                throw new BuildDotenvError(`Validation failed for env "${env}":\n${detail}`);
            }
        },
    },
};

// ── Config ─────────────────────────────────────────────────────

export function defineEnvSchema(config: EnvConfig): ResolvedConfig {
    const { product, envs } = config;

    inputValidation.config.productName(product);

    return { product, envs };
}

// ── IO ─────────────────────────────────────────────────────────

const io = {
    read: async (dir: string, env: string): Promise<EnvInputs> => {
        const configPath = path.resolve(dir, "env.config.mjs");
        const mod: unknown = await import(pathToFileURL(configPath).href);
        const config = inputValidation.config.defaultExport(mod, configPath);

        const candidates = [`.env.${env}.example`, ".env.example"];
        const found = candidates.map((f) => path.join(dir, f)).find((p) => existsSync(p));
        const examplePath = inputValidation.env.exampleFileExists(env, found);
        const example = parse(await readFile(examplePath, "utf8"));

        return { config, example };
    },
    write: async (dir: string, env: string, vars: readonly EnvVar[]): Promise<void> => {
        const sorted = [...vars].toSorted((a, b) => a.key.localeCompare(b.key));
        const record = Object.fromEntries(sorted.map((e) => [e.key, e.value]));
        const envPath = path.join(dir, ".env");

        await writeFile(envPath, stringify(record), { mode: 0o600 });
        await chmod(envPath, 0o600);
        logger.info(`.env created for ${env} in ${dir}`);
    },
};

// ── Env ────────────────────────────────────────────────────────

type EnvContext = {
    readonly env: string;
    readonly dir: string;
    readonly product: string;
    readonly schema: ZodObject;
};

type EnvState = {
    readonly ctx: EnvContext;
    readonly fileEnvs: readonly EnvVar[];
    readonly configEnvs: readonly EnvVar[];
    readonly ssmRefs: readonly EnvVar[];
    readonly vars: readonly EnvVar[];
};

function resolveRuntime(env?: string): Pick<EnvContext, "env" | "dir"> {
    return {
        env: env && env.length > 0 ? env : (process.env["NODE_ENV"] ?? "dev"),
        dir: process.cwd(),
    };
}

function parseState(env: string, dir: string, { config, example }: EnvInputs): EnvState {
    const envDef = inputValidation.config.environmentExists(env, config);

    const derived = envDef.derived ?? {};
    const ctx: EnvContext = {
        env,
        dir,
        product: config.product,
        schema: envDef.schema,
    };

    inputValidation.env.duplicateKeys([
        { source: "example", keys: Object.keys(example) },
        { source: "derived", keys: Object.keys(derived) },
        { source: "product", keys: ["PRODUCT"] },
    ]);

    const { file: fileVars = [], ssm: ssmVars = [] } = Object.groupBy(Object.entries(example), ([, value]) =>
        value.startsWith(SSM_PREFIX) ? "ssm" : "file",
    );
    const fileEnvs = fileVars.map(([key, value]) => ({ key, value }));
    const ssmRefs = ssmVars.map(([key, value]) => ({ key, value: value.slice(SSM_PREFIX.length) }));
    const derivedEnvs = Object.entries(derived).map(([key, value]) => ({ key, value }));
    const productEnv = { key: "PRODUCT", value: config.product };

    return { ctx, fileEnvs, configEnvs: [...derivedEnvs, productEnv], ssmRefs, vars: [] };
}

// Fetch SSM values and merge every layer in precedence order: file < ssm < config (derived, product).
async function resolveSsmState(state: EnvState): Promise<EnvState> {
    const { ctx, fileEnvs, configEnvs, ssmRefs } = state;

    inputValidation.runtime.awsProfile(ctx.product, ctx.env, process.env["AWS_PROFILE"]);

    const ssmEnvs = await fetchSsmValues(ctx.product, ssmRefs);
    const merged = [...fileEnvs, ...ssmEnvs, ...configEnvs];

    return { ...state, ssmRefs: [], vars: merged };
}

function validateState(state: EnvState): EnvState {
    const record = Object.fromEntries(state.vars.map((e) => [e.key, e.value]));

    inputValidation.env.requiredKeys(state.ctx.env, state.ctx.schema, record);
    inputValidation.env.schema(state.ctx.env, state.ctx.schema, record);

    return state;
}

async function buildEnv(env?: string): Promise<void> {
    const runtime = resolveRuntime(env);
    const inputs = await io.read(runtime.dir, runtime.env);
    const parsed = parseState(runtime.env, runtime.dir, inputs);
    const resolved = await resolveSsmState(parsed);
    const validated = validateState(resolved);

    await io.write(validated.ctx.dir, validated.ctx.env, validated.vars);
}

export const Env = {
    build: buildEnv,
};
