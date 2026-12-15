import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { BuildDotenvError } from './errors.js';
import type { Config, Environment } from './types.js';

const productSchema = z.string().regex(/^[a-z0-9]+$/, 'must be lowercase alphanumeric');

const environmentSchema = z.strictObject({
    schema: z.instanceof(z.ZodObject, { error: 'must be a Zod object schema' }),
    derived: z.custom((derived) => typeof derived === 'function', 'must be a function of the variables').optional(),
});

const oneEnvironmentSchema = environmentSchema.extend({ product: productSchema });

const namedEnvironmentsSchema = z.strictObject({
    product: productSchema,
    environments: z
        .record(z.string(), environmentSchema)
        .refine((environments) => Object.keys(environments).length > 0, 'must name at least one environment'),
});

/**
Checks the config's shape. It reads no file.
*/
export function defineConfig(config: Config): Config {
    const result = ('environments' in config ? namedEnvironmentsSchema : oneEnvironmentSchema).safeParse(config);

    if (!result.success) {
        throw new BuildDotenvError(`Invalid config:\n${z.prettifyError(result.error)}`);
    }

    return config;
}

export async function loadConfig(dir: string): Promise<Config> {
    const file = path.join(dir, 'env.config.mjs');

    if (!existsSync(file)) {
        throw new BuildDotenvError(`Config not found: ${file}`);
    }

    const module = (await import(pathToFileURL(file).href)) as { default?: Config };

    if (!module.default) {
        throw new BuildDotenvError(`${file} must have a default export: defineConfig({ ... })`);
    }

    return defineConfig(module.default);
}

/**
Picks the environment to build and its template file. A config without named environments ignores the name.
*/
export function selectEnvironment(
    config: Config,
    name = 'dev'
): Readonly<{ environment: Environment; templateFile: string }> {
    if (!('environments' in config)) {
        return { environment: config, templateFile: '.env.example' };
    }

    if (!Object.hasOwn(config.environments, name)) {
        throw new BuildDotenvError(
            `Environment "${name}" is not in the config. Available: ${Object.keys(config.environments).join(', ')}`
        );
    }

    return { environment: config.environments[name], templateFile: `.env.${name}.example` };
}
