import path from 'node:path';

import type { SSMClient } from '@aws-sdk/client-ssm';
import { z } from 'zod';

import { loadConfig, selectEnvironment } from './config.js';
import { checkDotenvTarget, writeDotenv } from './dotenv.js';
import { BuildDotenvError } from './errors.js';
import { readTemplate, resolveTemplate } from './template.js';
import type { Variables } from './types.js';

const variablesSchema = z.record(z.string(), z.string());

/**
Runs code from the config. What it throws may quote a secret, as JSON.parse does, so only its kind and place are told.
*/
async function runConfigCode<T>(label: string, run: () => T | Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof BuildDotenvError) {
            throw error;
        }

        const { name, stack = '' } = error instanceof Error ? error : { name: typeof error };
        const [place] = /env\.config\.mjs:\d+:\d+/.exec(stack) ?? [];

        throw new BuildDotenvError(
            `${label} threw ${name}${place ? ` at ${place}` : ''}. Its message may quote a secret, so it is hidden.`
        );
    }
}

async function check<T>(schema: z.ZodType<T>, value: unknown, problem: string): Promise<T> {
    const result = await runConfigCode('The schema', () => schema.safeParseAsync(value));

    if (!result.success) {
        throw new BuildDotenvError(`${problem}:\n${z.prettifyError(result.error)}`);
    }

    return result.data;
}

function addVariables(variables: Variables, added: Variables): Variables {
    const twice = Object.keys(added).filter((name) => Object.hasOwn(variables, name));

    if (twice.length > 0) {
        throw new BuildDotenvError(
            `${twice.join(', ')} set twice: PRODUCT and \`derived\` cannot replace a variable that is already set`
        );
    }

    return { ...variables, ...added };
}

/**
Builds the .env in a directory and returns the name of the template it used.
*/
export async function buildDotenv(dir: string, environmentName?: string, ssmClient?: SSMClient): Promise<string> {
    await checkDotenvTarget(dir);

    const config = await loadConfig(dir);
    const { environment, templateFile } = selectEnvironment(config, environmentName);
    const { schema, derived = (): Variables => ({}) } = environment;

    const template = await readTemplate(path.join(dir, templateFile));
    const resolved = await resolveTemplate(template, config.product, ssmClient);
    const withProduct = addVariables(resolved, { PRODUCT: config.product });
    const added = await runConfigCode('`derived`', () => derived(withProduct));
    const variables = addVariables(
        withProduct,
        await check(variablesSchema, added, '`derived` must return strings by name')
    );

    await check(schema, variables, `${templateFile} does not match the schema`);

    await writeDotenv(dir, variables);

    return templateFile;
}
