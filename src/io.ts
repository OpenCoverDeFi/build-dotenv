import { chmod, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse, stringify } from "envfile";

import { logger } from "./logger.js";
import { ExampleFileError } from "./errors.js";
import type { Env, ResolvedConfig } from "./types.js";

export type EnvInput = {
    readonly env: string;
    readonly dir: string;
    readonly config: ResolvedConfig;
    readonly example: Record<string, string>;
};

export function resolveEnv(env?: string): string {
    return env && env.length > 0 ? env : (process.env["NODE_ENV"] ?? "dev");
}

export async function loadEnvInputs(env?: string): Promise<EnvInput> {
    const resolvedEnv = resolveEnv(env);
    const dir = process.cwd();

    const configPath = path.resolve(dir, "env.config.mjs");
    const mod: unknown = await import(pathToFileURL(configPath).href);

    if (!mod || typeof mod !== "object" || !("default" in mod)) {
        throw new Error(`Config file must have a default export: ${configPath}`);
    }

    const config = (mod as { default: ResolvedConfig }).default;

    const candidates = [`.env.${resolvedEnv}.example`, ".env.example"];
    const found = candidates.map((f) => path.join(dir, f)).find((p) => existsSync(p));

    if (!found) {
        throw new ExampleFileError(resolvedEnv);
    }

    const example = parse(await readFile(found, "utf8"));

    return { env: resolvedEnv, dir, config, example };
}

export async function writeEnv(dir: string, env: string, envs: readonly Env[]): Promise<void> {
    const sorted = [...envs].toSorted((a, b) => a.key.localeCompare(b.key));
    const record = Object.fromEntries(sorted.map((e) => [e.key, e.value]));
    const envPath = path.join(dir, ".env");

    await writeFile(envPath, stringify(record), { mode: 0o600 });
    await chmod(envPath, 0o600);
    logger.info(`.env created for ${env} in ${dir}`);
}
