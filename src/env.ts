import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { logger } from './logger.js';
import { BuildDotenvError } from './errors.js';
import { resolveSsm } from './ssm.js';
import type { EnvName, EnvKey, EnvValue, EnvVars, BuildDotenv, Env } from './types.js';
import { loadConfig } from './config.js';

// Always wrap generated .env values in single quotes.
function encodeValue(key: EnvKey, value: EnvValue): string {
    if (value.includes("'")) {
        throw new BuildDotenvError(
            `Env value for "${key}" contains a single quote, which dotenv, shell and compose will read differently`
        );
    }

    return `'${value}'`;
}

export async function writeEnv(dir: string, envVars: EnvVars): Promise<void> {
    const envPath = path.join(dir, '.env');

    // Sorted alphabetically. Derived vars come last in declaration order so their values can
    // reference any earlier variable when a shell expands the file.
    const base = Object.entries(Object.fromEntries([...envVars.plain, ...envVars.ssm, ...envVars.product])).toSorted(
        ([a], [b]) => a.localeCompare(b)
    );

    const lines = [...base, ...envVars.derived].map(([key, value]) => `${key}=${encodeValue(key, value)}`);

    await writeFile(envPath, lines.length > 0 ? `${lines.join('\n')}\n` : '');
    await chmod(envPath, 0o400);

    logger.info(`.env created in ${dir}`);
}

function selectEnv(buildDotenvConfig: BuildDotenv, env?: EnvName): Env {
    if (buildDotenvConfig.kind === 'multi') {
        const selectedEnv = env?.trim() ?? 'dev';
        const selectedEnvConfig = buildDotenvConfig.env[selectedEnv];

        if (env === undefined) {
            logger.warn('Falling back to dev environment');
        }

        if (!selectedEnvConfig) {
            throw new BuildDotenvError(
                `Invalid config: Environment "${selectedEnv}" not found in config. Available: ${Object.keys(
                    buildDotenvConfig.env
                ).join(', ')}`
            );
        }

        return selectedEnvConfig;
    }

    if (env) {
        logger.warn(`Single-env config does not define named environments, ignoring "${env}"`);
    }

    return buildDotenvConfig.env;
}

export async function buildDotenv(env?: EnvName): Promise<void> {
    const dir = process.cwd();

    const config = await loadConfig(dir);
    const { product, envVars, schema } = selectEnv(config, env);

    const ssmVars = await resolveSsm({ product, envVars: envVars.ssm });
    const resolvedVars: EnvVars = { ...envVars, ssm: ssmVars };

    const result = schema
        .loose()
        .safeParse(
            Object.fromEntries([
                ...resolvedVars.plain,
                ...resolvedVars.ssm,
                ...resolvedVars.derived,
                ...resolvedVars.product,
            ])
        );

    if (!result.success) {
        const detail = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n');

        throw new BuildDotenvError(`Validation failed for ${env ?? 'dev'}:\n${detail}`);
    }

    await writeEnv(dir, resolvedVars);
}
