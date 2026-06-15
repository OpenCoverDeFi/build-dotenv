#!/usr/bin/env node

import { Command } from 'commander';

import { buildDotenv } from './env.js';
import { logger } from './logger.js';

const program = new Command();

program
    .name('build-dotenv')
    .description('Build a validated .env file from .env template files and AWS SSM values')
    .argument('[env]', 'environment name, e.g. dev or staging')
    .action(async (env?: string) => {
        try {
            await buildDotenv(env);
        } catch (error: unknown) {
            logger.error(error);
            process.exitCode = 1;
        }
    });

await program.parseAsync();
