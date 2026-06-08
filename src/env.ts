import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ZodObject, ZodType } from 'zod';

import { logger } from './logger.js';
import { BuildDotenvError } from './errors.js';
import { fetchSsmValues } from './ssm.js';
import { SSM_PREFIX, type EnvConfig, type EnvVar, type ResolvedConfig } from './types.js';

type EnvRecord = Readonly<Record<string, string>>;

function parseEnv(contents: string, fileName: string): Record<string, string> {
    return contents
        .split(/\r?\n/)
        .map((line, index) => ({ line: line.trim(), lineNumber: index + 1 }))
        .filter(({ line }) => line && !line.startsWith('#'))
        .reduce<Record<string, string>>((record, { line, lineNumber }) => {
            const separator = line.indexOf('=');

            if (separator === -1) {
                throw new BuildDotenvError(`Invalid env line in ${fileName}:${String(lineNumber)}`);
            }

            const key = line.slice(0, separator).trim();

            if (!key) {
                throw new BuildDotenvError(`Invalid env key in ${fileName}:${String(lineNumber)}`);
            }

            if (key in record) {
                throw new BuildDotenvError(`Duplicate env key "${key}" in ${fileName}:${String(lineNumber)}`);
            }

            const rawValue = line.slice(separator + 1).trim();
            const doubleQuoted = /^"((?:\\.|[^"\\])*)"(?:\s+#.*)?$/.exec(rawValue);
            const singleQuoted = /^'([^']*)'(?:\s+#.*)?$/.exec(rawValue);

            if ((rawValue.startsWith('"') || rawValue.startsWith("'")) && !doubleQuoted && !singleQuoted) {
                throw new BuildDotenvError(`Invalid quoted env value in ${fileName}:${String(lineNumber)}`);
            }

            const value = doubleQuoted
                ? (doubleQuoted[1] ?? '').replaceAll(
                      /\\([nrt"\\])/g,
                      (_, char: string) => ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' })[char] ?? char
                  )
                : (singleQuoted?.[1] ?? rawValue.replace(/\s+#.*$/, '').trim());

            return { ...record, [key]: value };
        }, {});
}

function stringifyEnv(record: Record<string, string>): string {
    const lines = Object.entries(record).map(([key, value]) => {
        const escaped = value
            .replaceAll('\\', '\\\\')
            .replaceAll('"', String.raw`\"`)
            .replaceAll('\n', String.raw`\n`)
            .replaceAll('\r', String.raw`\r`)
            .replaceAll('\t', String.raw`\t`);
        const formatted =
            /[\n\r\t]/.test(value) || /^["']/.test(value) || /^\s|\s$/.test(value) || /\s#/.test(value)
                ? `"${escaped}"`
                : value;

        return `${key}=${formatted}`;
    });

    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function assertProductName(product: string): void {
    if (!/^[a-z0-9]+$/.test(product)) {
        throw new BuildDotenvError(
            `Invalid config: Invalid product name: "${product}" (must be lowercase alphanumeric)`
        );
    }
}

function assertAwsProfile(product: string, env: string | undefined, awsProfile: string | undefined): void {
    if (!awsProfile) {
        return;
    }

    if (!awsProfile.startsWith(`${product}-`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`);
    }

    if (env && !awsProfile.endsWith(`-${env}`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`);
    }
}

function assertRequiredKeys(env: string | undefined, schema: ZodObject, record: EnvRecord): void {
    const missing = Object.keys(schema.shape).filter(
        (key) => !(schema.shape[key] as ZodType).safeParse(void 0).success && !(key in record)
    );

    if (missing.length > 0) {
        throw new BuildDotenvError(
            `Keys missing in ${env ? `.env.${env}.example` : '.env.example'}: ${missing.join(', ')}`
        );
    }
}

function assertSchema(env: string | undefined, schema: ZodObject, record: EnvRecord): void {
    const result = schema.loose().safeParse(record);

    if (result.success) {
        return;
    }

    const detail = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n');

    throw new BuildDotenvError(`Validation failed for ${env ? `env "${env}"` : '.env.example'}:\n${detail}`);
}

function warnDuplicateKeys(
    layers: readonly {
        readonly source: string;
        readonly keys: readonly string[];
    }[]
): void {
    layers
        .flatMap((layer) => layer.keys.map((key) => [key, layer.source] as const))
        .reduce<Record<string, string>>((seen, [key, source]) => {
            const previous = seen[key];

            if (previous) {
                logger.warn(`${source} overrides key "${key}" (from ${previous})`);
            }

            return { ...seen, [key]: source };
        }, {});
}

async function readExample(dir: string, env?: string): Promise<Record<string, string>> {
    const fileName = env ? `.env.${env}.example` : '.env.example';

    try {
        return parseEnv(await readFile(path.join(dir, fileName), 'utf8'), fileName);
    } catch (error) {
        const err = error as NodeJS.ErrnoException;

        if (err.code === 'ENOENT') {
            throw new BuildDotenvError(`Example file not found: ${fileName}`);
        }

        throw err;
    }
}

function splitExampleVars(example: Record<string, string>): {
    readonly fileEnvs: readonly EnvVar[];
    readonly ssmRefs: readonly EnvVar[];
} {
    return Object.entries(example).reduce<{
        fileEnvs: readonly EnvVar[];
        ssmRefs: readonly EnvVar[];
    }>(
        (acc, [key, value]) =>
            value.startsWith(SSM_PREFIX)
                ? { ...acc, ssmRefs: [...acc.ssmRefs, [key, value.slice(SSM_PREFIX.length)]] }
                : { ...acc, fileEnvs: [...acc.fileEnvs, [key, value]] },
        { fileEnvs: [], ssmRefs: [] }
    );
}

async function writeEnv(dir: string, env: string | undefined, vars: readonly EnvVar[]): Promise<void> {
    const envPath = path.join(dir, '.env');

    const record = Object.fromEntries([...vars].toSorted(([a], [b]) => a.localeCompare(b)));

    await writeFile(envPath, stringifyEnv(record));
    await chmod(envPath, 0o600);

    logger.info(`.env created${env ? ` for ${env}` : ''} in ${dir}`);
}

export function defineEnvSchema(config: EnvConfig): ResolvedConfig {
    assertProductName(config.product);

    const hasEnvs = 'envs' in config && config.envs !== undefined;
    const hasSchema = 'schema' in config && config.schema !== undefined;
    const hasDerived = 'derived' in config && config.derived !== undefined;

    if (hasEnvs && (hasSchema || hasDerived)) {
        throw new BuildDotenvError('Invalid config: Provide either top-level schema/derived or envs, not both');
    }

    if (!hasEnvs && !hasSchema) {
        throw new BuildDotenvError('Invalid config: Single-env config requires a top-level schema');
    }

    return config;
}

async function readConfig(dir: string): Promise<ResolvedConfig> {
    const configPath = path.resolve(dir, 'env.config.mjs');

    const mod: unknown = await import(pathToFileURL(configPath).href);

    if (!mod || typeof mod !== 'object' || !('default' in mod)) {
        throw new BuildDotenvError(`Config file must have a default export: ${configPath}`);
    }

    return defineEnvSchema((mod as { default: EnvConfig }).default);
}

async function buildEnv(envArg?: string): Promise<void> {
    const dir = process.cwd();

    const config = await readConfig(dir);
    const envArgValue = envArg && envArg.length > 0 ? envArg : undefined;
    let env: string | undefined;
    let schema: ZodObject;
    let derived: Readonly<Record<string, string>>;

    if ('envs' in config && config.envs) {
        env = envArgValue ?? 'dev';

        if (!envArgValue) {
            logger.warn('Environment argument was not provided, falling back to "dev"');
        }

        const envDef = config.envs[env];

        if (!envDef) {
            throw new BuildDotenvError(
                `Invalid config: Environment "${env}" not found in config. Available: ${Object.keys(config.envs).join(
                    ', '
                )}`
            );
        }

        schema = envDef.schema;
        derived = envDef.derived ?? {};
    } else {
        if (envArgValue) {
            logger.warn(`Single-env config does not define named environments, ignoring "${envArgValue}"`);
        }

        schema = config.schema;
        derived = config.derived ?? {};
    }

    const example = await readExample(dir, env);

    warnDuplicateKeys([
        {
            source: 'example',
            keys: Object.keys(example),
        },
        {
            source: 'derived',
            keys: Object.keys(derived),
        },
        {
            source: 'product',
            keys: ['PRODUCT'],
        },
    ]);

    const { fileEnvs, ssmRefs } = splitExampleVars(example);

    assertAwsProfile(config.product, env, process.env['AWS_PROFILE']);

    const ssmEnvs = await fetchSsmValues(config.product, ssmRefs);

    const vars: EnvVar[] = [...fileEnvs, ...ssmEnvs, ...Object.entries(derived), ['PRODUCT', config.product]];

    const record = Object.fromEntries(vars);

    assertRequiredKeys(env, schema, record);
    assertSchema(env, schema, record);

    await writeEnv(dir, env, vars);
}

export const Env = {
    build: buildEnv,
};
