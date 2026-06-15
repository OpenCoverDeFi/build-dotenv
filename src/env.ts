import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { logger } from './logger.js';
import { BuildDotenvError } from './errors.js';
import { resolveSsm } from './ssm.js';
import {
    type EnvName,
    type EnvKey,
    type EnvValue,
    type VarsBySource,
    type BuildDotenvConfig,
    type EnvConfig,
} from './types.js';

// Encode a value so it round-trips through `dotenv.parse`. We only ever wrap in single
// quotes or backticks, both of which dotenv treats as fully literal (double quotes are
// avoided because dotenv expands `\n`/`\r` inside them and offers no way to escape `"`).
// A value is left bare only when it round-trips unquoted: no surrounding whitespace and
// none of the characters dotenv treats specially (`#` comment, the quote characters, or a
// backslash). The one value we cannot represent is one containing both a single quote and
// a backtick, since neither literal quote style can wrap it.
function encodeValue(key: EnvKey, value: EnvValue): string {
    if (/[\n\r]/.test(value)) {
        throw new BuildDotenvError(`Invalid env value for "${key}": multiline values are not supported`);
    }

    if (!/^\s|\s$|[#"'`\\]/.test(value)) {
        return value;
    }

    if (!value.includes("'")) {
        return `'${value}'`;
    }

    if (!value.includes('`')) {
        return `\`${value}\``;
    }

    throw new BuildDotenvError(
        `Invalid env value for "${key}": values containing both a single quote and a backtick cannot be encoded`
    );
}

export async function writeEnv(dir: string, varsBySource: VarsBySource): Promise<void> {
    const envPath = path.join(dir, '.env');

    // Sorted alphabetically. Derived vars come last in declaration order so their values can
    // reference any earlier variable when a shell expands the file.
    const plain = Object.entries(
        Object.fromEntries([...varsBySource.envs, ...varsBySource.ssm, ...varsBySource.product])
    ).toSorted(([a], [b]) => a.localeCompare(b));

    const lines = [...plain, ...varsBySource.derived].map(([key, value]) => `${key}=${encodeValue(key, value)}`);

    await writeFile(envPath, lines.length > 0 ? `${lines.join('\n')}\n` : '');
    await chmod(envPath, 0o600);

    logger.info(`.env created ${dir}`);
}

async function loadConfig(dir: string): Promise<BuildDotenvConfig> {
    const configPath = path.resolve(dir, 'env.config.mjs');

    const mod: unknown = await import(`${pathToFileURL(configPath).href}?updated=${String(Date.now())}`);

    if (!mod || typeof mod !== 'object' || !('default' in mod)) {
        throw new BuildDotenvError(`Config file must have a default export: ${configPath}`);
    }

    return (mod as { default: BuildDotenvConfig }).default;
}

function selectEnvConfig(buildDotenvConfig: BuildDotenvConfig, env?: EnvName): EnvConfig {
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

    const { product, varsBySource, schema } = selectEnvConfig(await loadConfig(dir), env);

    const ssmVars = await resolveSsm({ product, envVars: varsBySource.ssm });
    const resolvedVars: VarsBySource = { ...varsBySource, ssm: ssmVars };

    const result = schema
        .loose()
        .safeParse(
            Object.fromEntries([
                ...resolvedVars.envs,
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
