#!/usr/bin/env node

import path from "node:path";
import { pathToFileURL } from "node:url";

import { buildDotenv } from "./build.js";
import { logger } from "./logger.js";
import type { ResolvedConfig } from "./types.js";

async function main(): Promise<void> {
    const arg = process.argv[2];
    const env = arg && arg.length > 0 ? arg : (process.env["NODE_ENV"] ?? "dev");
    const dir = process.cwd();

    const configPath = path.resolve(dir, "env.config.mjs");
    const configUrl = pathToFileURL(configPath).href;

    const mod: unknown = await import(configUrl);

    if (!mod || typeof mod !== "object" || !("default" in mod)) {
        throw new Error(`Config file must have a default export: ${configPath}`);
    }

    const config = (mod as { default: ResolvedConfig }).default;

    const awsProfile = process.env["AWS_PROFILE"];

    if (awsProfile && !awsProfile.startsWith(`${config.product}-`)) {
        throw new Error(
            `AWS_PROFILE "${awsProfile}" does not match product "${config.product}" (expected "${config.product}-*")`,
        );
    }

    if (awsProfile && !awsProfile.endsWith(`-${env}`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`);
    }

    await buildDotenv(config, env, dir);
}

try {
    await main();
} catch (error: unknown) {
    logger.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
