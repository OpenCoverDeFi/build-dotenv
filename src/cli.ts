#!/usr/bin/env node

import { buildDotenv } from "./build.js";
import { logger } from "./logger.js";

try {
    await buildDotenv(process.argv[2]);
} catch (error: unknown) {
    logger.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
