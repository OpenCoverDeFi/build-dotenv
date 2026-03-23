#!/usr/bin/env node

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { buildDotenv } from "./build.js";
import { logger } from "./logger.js";
import type { ResolvedConfig } from "./types.js";

async function main(): Promise<void> {
    const env = process.argv[2] ?? process.env["NODE_ENV"] ?? "dev";
    const dir = process.cwd();

    const configPath = resolve(dir, "env.config.mjs");
    const configUrl = pathToFileURL(configPath).href;

    const mod: unknown = await import(configUrl);
    if (!mod || typeof mod !== "object" || !("default" in mod)) {
        throw new Error(`Config file must have a default export: ${configPath}`);
    }
    const config = (mod as { default: ResolvedConfig }).default;

    const awsProfile = process.env["AWS_PROFILE"];
    if (awsProfile && !awsProfile.startsWith(`${config.product}-`)) {
        logger.error(`AWS_PROFILE "${awsProfile}" does not match product "${config.product}" (expected "${config.product}-*")`);
    }
    if (awsProfile && !awsProfile.endsWith(`-${env}`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`);
    }

    await buildDotenv(config, env, dir);
}

main().catch((err: unknown) => {
    logger.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
});
