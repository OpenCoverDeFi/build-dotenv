#!/usr/bin/env node

import { Command } from 'commander';

import { buildDotenv } from './build.js';
import { BuildDotenvError } from './errors.js';

await new Command()
    .name('build-dotenv')
    .description('Build the .env file from its checked-in template and AWS SSM parameters')
    .argument('[environment]', 'name of the environment in env.config.mjs (default: dev)')
    .action(async (environment?: string) => {
        try {
            const templateFile = await buildDotenv(process.cwd(), environment);

            console.log(`.env created from ${templateFile}`);
        } catch (error) {
            console.error(error instanceof BuildDotenvError ? error.message : error);
            // Also ends what the failed build leaves running, such as an SSM request that never answers.
            process.exit(1);
        }
    })
    .parseAsync();
