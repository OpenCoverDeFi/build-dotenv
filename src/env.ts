import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { logger } from './logger.js';
import { BuildDotenvError } from './errors.js';
import { resolveSsm } from './ssm.js';
import { type EnvName, type EnvRecord, type BuildDotenvConfig, type EnvConfig } from './types.js';

async function writeEnv(dir: string, record: EnvRecord): Promise<void> {
    const envPath = path.join(dir, '.env');
    const sortedRecord = Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b)));
    const lines = Object.entries(sortedRecord).map(([key, value]) => {
        if (/[\n\r]/.test(value)) {
            throw new BuildDotenvError(`Invalid env value for "${key}": multiline values are not supported`);
        }

        return `${key}=${value}`;
    });

    await writeFile(envPath, lines.length > 0 ? `${lines.join('\n')}\n` : '');
    await chmod(envPath, 0o600);

    logger.info(`.env created ${dir}`);
}

async function loadEnvConfig(dir: string, env?: EnvName): Promise<EnvConfig> {
    const configPath = path.resolve(dir, 'env.config.mjs');

    const mod: unknown = await import(`${pathToFileURL(configPath).href}?updated=${String(Date.now())}`);

    if (!mod || typeof mod !== 'object' || !('default' in mod)) {
        throw new BuildDotenvError(`Config file must have a default export: ${configPath}`);
    }

    const buildDotenvConfig = (mod as { default: BuildDotenvConfig }).default;

    if (buildDotenvConfig.kind === 'multi') {
        const selectedEnv = env?.trim() ?? 'dev';
        const selectedEnvConfig = buildDotenvConfig.envConfigs[selectedEnv];

        if (env === undefined) {
            logger.warn('Falling back to dev environment');
        }

        if (!selectedEnvConfig) {
            throw new BuildDotenvError(
                `Invalid config: Environment "${selectedEnv}" not found in config. Available: ${Object.keys(
                    buildDotenvConfig.envConfigs
                ).join(', ')}`
            );
        }

        return selectedEnvConfig;
    }

    if (env) {
        logger.warn(`Single-env config does not define named environments, ignoring "${env}"`);
    }

    return buildDotenvConfig.envConfig;
}

export async function buildDotenv(env?: EnvName): Promise<void> {
    const dir = process.cwd();

    const { product, varsBySource, schema } = await loadEnvConfig(dir, env);

    const ssmVars = await resolveSsm({ product, envVars: varsBySource.ssm });

    const record: EnvRecord = Object.fromEntries([
        ...varsBySource.envs,
        ...ssmVars,
        ...varsBySource.derived,
        ...varsBySource.product,
    ]);

    const result = schema.loose().safeParse(record);

    if (!result.success) {
        const detail = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n');

        throw new BuildDotenvError(`Validation failed for ${env ?? 'dev'}:\n${detail}`);
    }

    await writeEnv(dir, record);
}
