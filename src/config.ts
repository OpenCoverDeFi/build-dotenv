import { readFileSync } from 'node:fs';
import path from 'node:path';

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
        schema: z.instanceof(z.ZodObject),
        derived: z.record(z.string(), z.string()).default({}),
        envs: z.never().optional(),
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
        schema: z.instanceof(z.ZodObject),
        derived: z.record(z.string(), z.string()).default({}),
    })
    .strict();

const multiConfigSchema = z
    .object({
        product: productSchema,
        envs: z.record(z.string(), envSchemaSchema).refine((envs) => Object.keys(envs).length > 0, {
            message: 'At least one environment must be configured',
        }),
        schema: z.never().optional(),
        derived: z.never().optional(),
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

const configSchema = z.union([multiConfigSchema, singleConfigSchema]);

export function defineConfig(config: SchemaConfig): BuildDotenvConfig {
    const result = configSchema.safeParse(config);

    if (!result.success) {
        throw new BuildDotenvError(`Invalid config: ${result.error.issues[0]?.message ?? 'Invalid schema config'}`);
    }

    return result.data;
}
