import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parse } from 'dotenv';
import { z } from 'zod';

import { BuildDotenvError } from './errors.js';
import { logger } from './logger.js';
import type {
    Configs,
    EnvKey,
    EnvTemplateFilePath,
    EnvVar,
    Schema,
    SchemaConfig,
    EnvVars,
    EnvConfig,
} from './types.js';

const productSchema = z.string().regex(/^[a-z0-9]+$/, {
    message: 'Invalid product name (must be lowercase alphanumeric)',
});

const schemaDefSchema = z
    .object({
        schema: z.instanceof(z.ZodObject),
        derived: z.record(z.string(), z.string()).default({}),
    })
    .strict();

function readVars(templateFilePath: EnvTemplateFilePath): readonly EnvVar[] {
    try {
        return Object.entries(parse(readFileSync(path.join(process.cwd(), templateFilePath), 'utf8')));
    } catch (error) {
        const err = error as NodeJS.ErrnoException;

        if (err.code === 'ENOENT') {
            throw new BuildDotenvError(`Invalid config: Env template file not found: ${templateFilePath}`);
        }

        throw err;
    }
}

function makeSchemaConfigEntry({
    product,
    env,
    templateFilePath,
    schemaDef,
}: {
    product: string;
    env: string;
    templateFilePath: EnvTemplateFilePath;
    schemaDef: Required<Schema>;
}): EnvConfig {
    const templateKeys = readVars(templateFilePath);
    const vars = templateKeys.reduce<EnvVars>(
        (acc, [key, value]) =>
            value.startsWith('ssm:')
                ? { ...acc, ssm: [...acc.ssm, [key, value.slice('ssm:'.length)]] }
                : { ...acc, envs: [...acc.envs, [key, value]] },
        {
            envs: [],
            ssm: [],
            derived: Object.entries(schemaDef.derived),
            product: [['PRODUCT', product]],
        }
    );

    [
        ...vars.envs.map(([key]) => [key, 'envs'] as const),
        ...vars.ssm.map(([key]) => [key, 'ssm'] as const),
        ...vars.derived.map(([key]) => [key, 'derived'] as const),
        ...vars.product.map(([key]) => [key, 'product'] as const),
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
        vars,
        schema: schemaDef.schema,
    };
}

const singleSchemaConfigSchema = z
    .object({
        product: productSchema,
        schema: z.instanceof(z.ZodObject),
        derived: z.record(z.string(), z.string()).default({}),
        envs: z.never().optional(),
    })
    .strict()
    .transform(
        ({ product, schema, derived }): Configs => ({
            kind: 'single',
            product,
            env: makeSchemaConfigEntry({
                env: '',
                product,
                templateFilePath: '.env.example',
                schemaDef: {
                    schema,
                    derived,
                },
            }),
        })
    );

const multiSchemaConfigSchema = z
    .object({
        product: productSchema,
        envs: z.record(z.string(), schemaDefSchema).refine((envs) => Object.keys(envs).length > 0, {
            message: 'At least one environment must be configured',
        }),
        schema: z.never().optional(),
        derived: z.never().optional(),
    })
    .strict()
    .transform(({ product, envs }): Configs => {
        const parsedEnvs = Object.fromEntries(
            Object.entries(envs).map(([env, envDef]) => [
                env,
                makeSchemaConfigEntry({
                    product,
                    env,
                    templateFilePath: `.env.${env}.example`,
                    schemaDef: envDef,
                }),
            ])
        );

        return {
            kind: 'multi',
            product,
            envs: parsedEnvs,
        };
    });

const schemaConfigSchema = z.union([multiSchemaConfigSchema, singleSchemaConfigSchema]);

export function defineSchemaConfig(config: SchemaConfig): Configs {
    const configs = schemaConfigSchema.safeParse(config);

    if (!configs.success) {
        throw new BuildDotenvError(`Invalid config: ${configs.error.issues[0]?.message ?? 'Invalid schema config'}`);
    }

    return configs.data;
}
