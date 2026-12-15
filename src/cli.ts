#!/usr/bin/env node

import { Command } from 'commander';

import { buildDotenv, checkTemplates } from './build.js';
import { BuildDotenvError } from './errors.js';

await new Command()
    .name('build-dotenv')
    .description('Build the .env file from its checked-in template and AWS SSM parameters')
    .argument('[environment]', 'name of the environment in env.config.mjs (default: dev, or every one with --check)')
    .option(
        '--check',
        "build every environment's .env with SSM parameter names as values, without AWS, and write nothing"
    )
    .action(async (environment: string | undefined, { check }: Readonly<{ check?: boolean }>) => {
        try {
            if (check) {
                const templateFiles = await checkTemplates(process.cwd(), environment);

                console.log(`Checked ${templateFiles.join(', ')}`);
            } else {
                const templateFile = await buildDotenv(process.cwd(), environment);

                console.log(`.env created from ${templateFile}`);
            }
        } catch (error) {
            console.error(error instanceof BuildDotenvError ? error.message : error);
            process.exitCode = 1;
        }
    })
    .parseAsync();
