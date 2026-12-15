import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { loadConfig, selectEnvironment } from './config.js';
import { checkDotenv, formatDotenv, writeDotenv } from './dotenv.js';
import { BuildDotenvError } from './errors.js';
import { fetchFromSsm, type FetchParameters, readTemplate, resolveTemplate } from './template.js';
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

async function checkAgainstSchema<T>(schema: z.ZodType<T>, value: unknown, problem: string): Promise<T> {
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
Builds the text of one environment's .env from its template.
*/
async function buildDotenvText(
    dir: string,
    product: string,
    { environment, templateFile }: ReturnType<typeof selectEnvironment>,
    fetchParameters: FetchParameters
): Promise<string> {
    const { schema, derived = (): Variables => ({}) } = environment;

    const template = await readTemplate(path.join(dir, templateFile));
    const resolved = await resolveTemplate(template, product, fetchParameters);
    const withProduct = addVariables(resolved, { PRODUCT: product });
    const added = await runConfigCode('`derived`', () => derived(withProduct));
    const variables = addVariables(
        withProduct,
        await checkAgainstSchema(variablesSchema, added, '`derived` must return strings by name')
    );

    await checkAgainstSchema(schema, variables, `${templateFile} does not match the schema`);

    return formatDotenv(variables);
}

/**
Builds the .env in a directory and returns the name of the template it used.
*/
export async function buildDotenv(dir: string, environmentName?: string): Promise<string> {
    await checkDotenv(dir);

    const config = await loadConfig(dir);
    const selected = selectEnvironment(config, environmentName);

    await writeDotenv(dir, await buildDotenvText(dir, config.product, selected, fetchFromSsm));

    return selected.templateFile;
}

/**
Checks every environment's template as buildDotenv does, with each SSM parameter's name standing in for its value. With
named environments, a template whose environment is not in the config fails too. It fetches no secret and writes
nothing, and returns the names of the templates it checked.
*/
export async function checkTemplates(dir: string): Promise<string[]> {
    const config = await loadConfig(dir);
    const files = await readdir(dir);
    const namesWithTemplate = files.flatMap((file) => /^\.env\.(.+)\.example$/.exec(file)?.slice(1) ?? []);
    const environmentNames =
        'environments' in config
            ? [...new Set([...Object.keys(config.environments), ...namesWithTemplate])]
            : [undefined];
    const nameAsValue: FetchParameters = (names) => Promise.resolve(new Map(names.map((name) => [name, name])));

    return Promise.all(
        environmentNames.map(async (environmentName) => {
            const selected = selectEnvironment(config, environmentName);

            try {
                await buildDotenvText(dir, config.product, selected, nameAsValue);
            } catch (error) {
                // One run checks several templates, so each error names its own.
                if (error instanceof BuildDotenvError && !error.message.includes(selected.templateFile)) {
                    throw new BuildDotenvError(`${selected.templateFile}: ${error.message}`);
                }

                throw error;
            }

            return selected.templateFile;
        })
    );
}
