import { chmod, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse, stringify } from "envfile";
import type { ZodObject } from "zod";

import { logger } from "./logger.js";
import { ConfigError, ExampleFileError, ValidationError } from "./errors.js";
import { fetchSsmValues } from "./ssm.js";
import { SSM_PREFIX, type EnvConfig, type EnvVar, type ResolvedConfig } from "./types.js";

// ── Config ─────────────────────────────────────────────────────

export function defineEnvSchema(config: EnvConfig): ResolvedConfig {
    const { product, envs } = config;

    if (!/^[a-z0-9]+$/.test(product)) {
        throw new ConfigError(`Invalid product name: "${product}" (must be lowercase alphanumeric)`);
    }

    return { product, envs };
}

// ── Inputs ─────────────────────────────────────────────────────

async function readExample(dir: string, env: string): Promise<Record<string, string>> {
    const candidates = [`.env.${env}.example`, ".env.example"];
    const found = candidates.map((f) => path.join(dir, f)).find((p) => existsSync(p));

    if (!found) {
        throw new ExampleFileError(env);
    }

    return parse(await readFile(found, "utf8"));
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

// ── Validation ─────────────────────────────────────────────────

function errorAwsProfile(product: string, env: string): void {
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

function errorMissingKeys(env: string, schema: ZodObject, merged: readonly EnvVar[]): void {
    const present = new Set(merged.map((e) => e.key));
    const missing = Object.keys(schema.shape).filter(
        (key) => !(schema.shape[key] as { isOptional: () => boolean }).isOptional() && !present.has(key),
    );

    if (missing.length > 0) {
        throw new ExampleFileError(env, missing);
    }
}

function errorInvalidSchema(env: string, schema: ZodObject, merged: readonly EnvVar[]): void {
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

// ── Output ─────────────────────────────────────────────────────

async function writeEnv(dir: string, env: string, vars: readonly EnvVar[]): Promise<void> {
    const sorted = [...vars].toSorted((a, b) => a.key.localeCompare(b.key));
    const record = Object.fromEntries(sorted.map((e) => [e.key, e.value]));
    const envPath = path.join(dir, ".env");

    await writeFile(envPath, stringify(record), { mode: 0o600 });
    await chmod(envPath, 0o600);
    logger.info(`.env created for ${env} in ${dir}`);
}

// ── Env ────────────────────────────────────────────────────────

type EnvContext = {
    readonly env: string;
    readonly dir: string;
    readonly product: string;
    readonly schema: ZodObject;
    readonly example: Record<string, string>;
    readonly derived: Readonly<Record<string, string>>;
};

type EnvState = {
    readonly ctx: EnvContext;
    readonly fileEnvs: readonly EnvVar[];
    readonly configEnvs: readonly EnvVar[];
    readonly ssmRefs: readonly EnvVar[];
    readonly vars: readonly EnvVar[];
};

// Resolve the env name, import the config, and read the example file.
async function loadState(env?: string): Promise<EnvState> {
    const resolved = env && env.length > 0 ? env : (process.env["NODE_ENV"] ?? "dev");
    const dir = process.cwd();

    const configPath = path.resolve(dir, "env.config.mjs");
    const mod: unknown = await import(pathToFileURL(configPath).href);

    if (!mod || typeof mod !== "object" || !("default" in mod)) {
        throw new Error(`Config file must have a default export: ${configPath}`);
    }

    const config = (mod as { default: ResolvedConfig }).default;
    const envDef = config.envs[resolved];

    if (!envDef) {
        throw new ConfigError(
            `Environment "${resolved}" not found in config. Available: ${Object.keys(config.envs).join(", ")}`,
        );
    }

    const example = await readExample(dir, resolved);
    const ctx = {
        env: resolved,
        dir,
        product: config.product,
        schema: envDef.schema,
        example,
        derived: envDef.derived ?? {},
    };

    return { ctx, fileEnvs: [], configEnvs: [], ssmRefs: [], vars: [] };
}

// Split the example into file vars + SSM refs, and build the config layer (derived + PRODUCT).
function parseState({ ctx }: EnvState): EnvState {
    warnDuplicateKeys([
        { source: "example", keys: Object.keys(ctx.example) },
        { source: "derived", keys: Object.keys(ctx.derived) },
        { source: "product", keys: ["PRODUCT"] },
    ]);

    const groups = Object.groupBy(Object.entries(ctx.example), ([, value]) =>
        value.startsWith(SSM_PREFIX) ? "ssm" : "file",
    );
    const fileEnvs = (groups.file ?? []).map(([key, value]) => ({ key, value }));
    const ssmRefs = (groups.ssm ?? []).map(([key, value]) => ({ key, value: value.slice(SSM_PREFIX.length) }));
    const derivedEnvs = Object.entries(ctx.derived).map(([key, value]) => ({ key, value }));
    const productEnv = { key: "PRODUCT", value: ctx.product };

    return { ctx, fileEnvs, configEnvs: [...derivedEnvs, productEnv], ssmRefs, vars: [] };
}

// Fetch SSM values and merge every layer in precedence order: file < ssm < config (derived, product).
async function resolveSsmState(state: EnvState): Promise<EnvState> {
    const { ctx, fileEnvs, configEnvs, ssmRefs } = state;

    errorAwsProfile(ctx.product, ctx.env);

    const ssmEnvs = await fetchSsmValues(ctx.product, ssmRefs);
    const merged = [...fileEnvs, ...ssmEnvs, ...configEnvs];

    return { ...state, ssmRefs: [], vars: merged };
}

function validateState(state: EnvState): EnvState {
    errorMissingKeys(state.ctx.env, state.ctx.schema, state.vars);
    errorInvalidSchema(state.ctx.env, state.ctx.schema, state.vars);

    return state;
}

async function writeState(state: EnvState): Promise<EnvState> {
    await writeEnv(state.ctx.dir, state.ctx.env, state.vars);

    return state;
}

// A thenable pipeline: every stage enqueues onto an internal promise, so stages
// dot-chain across async boundaries and `await` runs the whole chain.
export class Env implements PromiseLike<undefined> {
    private constructor(private readonly pending: Promise<EnvState>) {}

    public static async build(env?: string): Promise<void> {
        await Env.load(env).parse().resolveSsm().validate().write();
    }

    public static load(env?: string): Env {
        return new Env(loadState(env));
    }

    public parse(): Env {
        return this.step(parseState);
    }

    public resolveSsm(): Env {
        return this.step(resolveSsmState);
    }

    public validate(): Env {
        return this.step(validateState);
    }

    public write(): Env {
        return this.step(writeState);
    }

    // Makes Env awaitable so the chain runs and errors propagate via the promise.
    // eslint-disable-next-line unicorn/no-thenable
    public then<R1 = undefined, R2 = never>(
        onFulfilled?: ((value: undefined) => R1 | PromiseLike<R1>) | null,
        onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ): PromiseLike<R1 | R2> {
        // eslint-disable-next-line unicorn/no-useless-undefined
        return this.pending.then(() => undefined).then(onFulfilled, onRejected);
    }

    private step(fn: (state: EnvState) => EnvState | Promise<EnvState>): Env {
        return new Env(this.pending.then(fn));
    }
}
