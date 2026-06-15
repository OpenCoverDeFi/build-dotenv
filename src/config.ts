import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parse } from 'dotenv';
import { z } from 'zod';

import { BuildDotenvError } from './errors.js';
import { logger } from './logger.js';
import type {
    BuildDotenvConfig,
    EnvKey,
    TemplateFile,
    EnvVar,
    EnvSchema,
    SchemaConfig,
    VarsBySource,
    EnvConfig,
} from './types.js';

function readVars(varsFilePath: TemplateFile): readonly EnvVar[] {
    try {
        return Object.entries(parse(readFileSync(path.join(process.cwd(), varsFilePath), 'utf8')));
    } catch (error) {
        const err = error as NodeJS.ErrnoException;

        if (err.code === 'ENOENT') {
            throw new BuildDotenvError(`Invalid config: Env template file not found: ${varsFilePath}`);
        }

        throw err;
    }
}

function makeEnvConfig({
    product,
    env,
    varsFilePath,
    envSchema,
}: {
    product: string;
    env: string;
    varsFilePath: TemplateFile;
    envSchema: Required<EnvSchema>;
}): EnvConfig {
    const vars = readVars(varsFilePath);
    const varsBySource = vars.reduce<VarsBySource>(
        (acc, [key, value]) =>
            value.startsWith('ssm:')
                ? { ...acc, ssm: [...acc.ssm, [key, value.slice('ssm:'.length)]] }
                : { ...acc, envs: [...acc.envs, [key, value]] },
        {
            envs: [],
            ssm: [],
            derived: Object.entries(envSchema.derived),
            product: [['PRODUCT', product]],
        }
    );

    [
        ...varsBySource.envs.map(([key]) => [key, 'envs'] as const),
        ...varsBySource.ssm.map(([key]) => [key, 'ssm'] as const),
        ...varsBySource.derived.map(([key]) => [key, 'derived'] as const),
        ...varsBySource.product.map(([key]) => [key, 'product'] as const),
    ].reduce<Record<EnvKey, string>>((seen, [key, source]) => {
        const previous = seen[key];

        if (previous) {
            logger.warn(`${source} overrides key "${key}" (from ${previous})`);
        }

        return { ...seen, [key]: source };
    }, {});

    return {
        product,
        env,
        varsBySource,
        schema: envSchema.schema,
    };
}

const productSchema = z.string().regex(/^[a-z0-9]+$/, {
    message: 'Invalid product name (must be lowercase alphanumeric)',
});

const singleConfigSchema = z
    .object({
        product: productSchema,
        schema: z.instanceof(z.ZodObject, { message: 'A Zod object schema is required' }),
        derived: z.record(z.string(), z.string()).default({}),
        envs: z.never({ message: '`envs` is only valid in a multi-env config' }).optional(),
    })
    .strict()
    .transform(
        ({ product, schema, derived }): BuildDotenvConfig => ({
            kind: 'single',
            product,
            envConfig: makeEnvConfig({
                env: '',
                product,
                varsFilePath: '.env.example',
                envSchema: {
                    schema,
                    derived,
                },
            }),
        })
    );

const envSchemaSchema = z
    .object({
        schema: z.instanceof(z.ZodObject, { message: 'Each env must define a Zod object schema' }),
        derived: z.record(z.string(), z.string()).default({}),
    })
    .strict();

const multiConfigSchema = z
    .object({
        product: productSchema,
        envs: z.record(z.string(), envSchemaSchema).refine((envs) => Object.keys(envs).length > 0, {
            message: 'At least one environment must be configured',
        }),
        schema: z
            .never({ message: '`schema` is only valid in a single-env config; use `envs` for multiple' })
            .optional(),
        derived: z.never({ message: '`derived` must be set per-env inside `envs`' }).optional(),
    })
    .strict()
    .transform(({ product, envs }): BuildDotenvConfig => {
        const envConfigs = Object.fromEntries(
            Object.entries(envs).map(([env, envDef]) => [
                env,
                makeEnvConfig({
                    product,
                    env,
                    varsFilePath: `.env.${env}.example`,
                    envSchema: envDef,
                }),
            ])
        );

        return {
            kind: 'multi',
            product,
            envConfigs,
        };
    });

export function defineConfig(config: SchemaConfig): BuildDotenvConfig {
    // A config is either single-env or multi-env. The shapes are mutually exclusive, but a
    // Zod union reports generic "invalid union" errors that hide the useful branch-specific
    // message. Parse each branch explicitly so we can return the matching config or report
    // the closest schema error.
    const single = singleConfigSchema.safeParse(config);

    if (single.success) {
        return single.data;
    }

    const multi = multiConfigSchema.safeParse(config);

    if (multi.success) {
        return multi.data;
    }

    // Neither matched: report the errors from the closest shape (the one with fewer issues).
    const error = multi.error.issues.length < single.error.issues.length ? multi.error : single.error;
    const detail = error.issues.map((issue) => `  ${issue.path.join('.') || '(config)'}: ${issue.message}`).join('\n');

    throw new BuildDotenvError(`Invalid config:\n${detail}`);
}

/*
 * Importing env.config.mjs evaluates its top-level `defineConfig(...)` call.
 * That validates the config during module loading, so invalid configs throw
 * before any env template is read or any SSM parameter is fetched.
 */
export async function loadConfig(dir: string): Promise<BuildDotenvConfig> {
    const configPath = path.resolve(dir, 'env.config.mjs');

    const mod: unknown = await import(pathToFileURL(configPath).href);

    if (!mod || typeof mod !== 'object' || !('default' in mod)) {
        throw new BuildDotenvError(`Config file must have a default export: ${configPath}`);
    }

    return (mod as { default: BuildDotenvConfig }).default;
}
