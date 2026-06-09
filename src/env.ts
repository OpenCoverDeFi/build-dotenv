import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parse } from 'dotenv';
import type { ZodObject, ZodType } from 'zod';

import { logger } from './logger.js';
import { BuildDotenvError } from './errors.js';
import { resolveSsm } from './ssm.js';
import {
    EnvRecord,
    ParsedSchemaConfig,
    SchemaVariables,
    SSM_PREFIX,
    type EnvKey,
    type EnvVar,
    type SchemaConfig,
    type SchemaEnv,
    type SchemaFilePath,
} from './types.js';


export function defineSchemaConfig(config: SchemaConfig, nodeEnv?: SchemaEnv): ParsedSchemaConfig {
     if (!/^[a-z0-9]+$/.test(config.product)) {
        throw new BuildDotenvError(
            `Invalid config: Invalid product name: "${config.product}" (must be lowercase alphanumeric)`
        );
    }

    const hasEnvs = 'envs' in config && config.envs !== undefined;
    const hasSchema = 'schema' in config && config.schema !== undefined;
    const hasDerived = 'derived' in config && config.derived !== undefined;

    if (hasEnvs && (hasSchema || hasDerived)) {
        throw new BuildDotenvError('Invalid config: Provide either top-level schema/derived or envs, not both');
    }

    if (!hasEnvs && !hasSchema) {
        throw new BuildDotenvError('Invalid config: Single-env config requires a top-level schema');
    }

    if (hasEnvs) {
        const schemaEnv = nodeEnv ?? 'dev';

        if (nodeEnv === undefined) {
            logger.warn('Environment argument was not provided, falling back to "dev"');
        }

        const envDef = config.envs[schemaEnv];

        if (!envDef) {
            throw new BuildDotenvError(
                `Invalid config: Environment "${schemaEnv}" not found in config. Available: ${Object.keys(
                    config.envs
                ).join(', ')}`
            );
        }

        return {
            product: config.product,
            schemaFilePath: `.env.${schemaEnv}.schema`,
            schema: envDef.schema,
            derived: envDef.derived ?? {},
        };
    }

    if (nodeEnv) {
        logger.warn(`Single-env config does not define named environments, ignoring "${nodeEnv}"`);
    }

    return {
        product: config.product,
        schemaFilePath: '.env.schema',
        schema: config.schema,
        derived: config.derived ?? {},
    };
}


function stringifyEnv(record: EnvRecord): string {
    const lines = Object.entries(record).map(([key, value]) => {
        if (/[\n\r]/.test(value)) {
            throw new BuildDotenvError(`Invalid env value for "${key}": multiline values are not supported`);
        }

        return `${key}=${value}`;
    });

    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

async function writeEnv(dir: string, schemaFilePath: SchemaFilePath, record: EnvRecord): Promise<void> {
    const envPath = path.join(dir, '.env');

    const sortedRecord = Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b)));

    await writeFile(envPath, stringifyEnv(sortedRecord));
    await chmod(envPath, 0o600);

    logger.info(`.env created from ${schemaFilePath} in ${dir}`);
}


function assertAwsProfile(product: string, schemaFilePath: SchemaFilePath, awsProfile: string | undefined): void {
    if (!awsProfile) {
        return;
    }

    const schemaEnv =
        schemaFilePath === '.env.schema' ? undefined : schemaFilePath.replace(/^\.env\./, '').replace(/\.schema$/, '');

    if (!awsProfile.startsWith(`${product}-`)) {
        logger.warn(`AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`);
    }

    if (schemaEnv && !awsProfile.endsWith(`-${schemaEnv}`)) {
        logger.warn(
            `AWS_PROFILE "${awsProfile}" does not match environment "${schemaEnv}" (expected "*-${schemaEnv}")`
        );
    }
}

function assertRequiredKeys(schemaFilePath: SchemaFilePath, schema: ZodObject, record: EnvRecord): void {
    const missing = Object.keys(schema.shape).filter(
        (key) => !(schema.shape[key] as ZodType).safeParse(void 0).success && !(key in record)
    );

    if (missing.length > 0) {
        throw new BuildDotenvError(`Keys missing in ${schemaFilePath}: ${missing.join(', ')}`);
    }
}

function assertSchema(schemaFilePath: SchemaFilePath, schema: ZodObject, record: EnvRecord): void {
    const result = schema.loose().safeParse(record);

    if (result.success) {
        return;
    }

    const detail = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n');

    throw new BuildDotenvError(`Validation failed for ${schemaFilePath}:\n${detail}`);
}

function warnDuplicateKeys(
    layers: readonly {
        readonly source: string;
        readonly keys: readonly EnvKey[];
    }[]
): void {
    layers
        .flatMap((layer) => layer.keys.map((key) => [key, layer.source] as const))
        .reduce<Record<EnvKey, string>>((seen, [key, source]) => {
            const previous = seen[key];

            if (previous) {
                logger.warn(`${source} overrides key "${key}" (from ${previous})`);
            }

            return { ...seen, [key]: source };
        }, {});
}

async function readSchemaVariables(dir: string, schemaFilePath: SchemaFilePath): Promise<SchemaVariables> {
    try {
        const schemaVariables = parse(await readFile(path.join(dir, schemaFilePath), 'utf8'));
        const { fileEnvs, ssmRefs } = Object.entries(schemaVariables).reduce<{
            fileEnvs: readonly EnvVar[];
            ssmRefs: readonly EnvVar[];
        }>(
            (acc, [key, value]) =>
                value.startsWith(SSM_PREFIX)
                    ? { ...acc, ssmRefs: [...acc.ssmRefs, [key, value.slice(SSM_PREFIX.length)]] }
                    : { ...acc, fileEnvs: [...acc.fileEnvs, [key, value]] },
            { fileEnvs: [], ssmRefs: [] }
        );

        return {
            fileEnvs,
            ssmRefs,
            schemaKeys: Object.keys(schemaVariables),
        };
    } catch (error) {
        const err = error as NodeJS.ErrnoException;

        if (err.code === 'ENOENT') {
            throw new BuildDotenvError(`Schema file not found: ${schemaFilePath}`);
        }

        throw err;
    }
}



async function readAndParseSchemaConfig(
    dir: string,
    nodeEnv: SchemaEnv | undefined
): Promise<ParsedSchemaConfig> {
    const configPath = path.resolve(dir, 'env.config.mjs');

    const mod: unknown = await import(pathToFileURL(configPath).href);

    if (!mod || typeof mod !== 'object' || !('default' in mod)) {
        throw new BuildDotenvError(`Config file must have a default export: ${configPath}`);
    }

    return defineSchemaConfig((mod as { default: SchemaConfig }).default, nodeEnv);
}

export async function buildDotEnv(nodeEnv?: SchemaEnv): Promise<void> {
    const dir = process.cwd();

    const { product, schemaFilePath, schema, derived } = await readAndParseSchemaConfig(dir, nodeEnv);

    const { fileEnvs, ssmRefs, schemaKeys } = await readSchemaVariables(dir, schemaFilePath);

    warnDuplicateKeys([
        {
            source: 'schema',
            keys: schemaKeys,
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

    assertAwsProfile(product, schemaFilePath, process.env['AWS_PROFILE']);

    const ssmEnvs = await resolveSsm({ product, mappings: ssmRefs });

    const record: EnvRecord = Object.fromEntries([
        ...fileEnvs,
        ...ssmEnvs,
        ...Object.entries(derived),
        ['PRODUCT', product],
    ]);

    assertRequiredKeys(schemaFilePath, schema, record);
    assertSchema(schemaFilePath, schema, record);

    await writeEnv(dir, schemaFilePath, record);
}
