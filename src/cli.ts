#!/usr/bin/env node

import { Env } from './env.js';
import { logger } from './logger.js';

try {
    await Env.build(process.argv[2]);
} catch (error: unknown) {
    logger.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
