import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { loadConfig, selectEnvironment } from './config.js';
import { checkDotenv, formatDotenv, writeDotenv } from './dotenv.js';
import { BuildDotenvError } from './errors.js';
import { type FetchParameters, readTemplate, resolveTemplate } from './template.js';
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
Builds the text of one environment's .env from its template.
*/
async function buildText(
    dir: string,
    product: string,
    { environment, templateFile }: ReturnType<typeof selectEnvironment>,
    fetchParameters?: FetchParameters
): Promise<string> {
    const { schema, derived = (): Variables => ({}) } = environment;

    const template = await readTemplate(path.join(dir, templateFile));
    const resolved = await resolveTemplate(template, product, fetchParameters);
    const withProduct = addVariables(resolved, { PRODUCT: product });
    const added = await runConfigCode('`derived`', () => derived(withProduct));
    const variables = addVariables(
        withProduct,
        await check(variablesSchema, added, '`derived` must return strings by name')
    );

    await check(schema, variables, `${templateFile} does not match the schema`);

    return formatDotenv(variables);
}

/**
Builds the .env in a directory and returns the name of the template it used.
*/
export async function buildDotenv(dir: string, environmentName?: string): Promise<string> {
    await checkDotenv(dir);

    const config = await loadConfig(dir);
    const selected = selectEnvironment(config, environmentName);

    await writeDotenv(dir, await buildText(dir, config.product, selected));

    return selected.templateFile;
}

/**
Checks every environment's template against its schema as buildDotenv does, with each secret's `ssm:` name standing in
for its value. An environment is one in the config or one with a template, so a template whose environment is gone
fails, as its deploy would. It fetches no secret and writes nothing, and returns the names of the templates it checked.
*/
export async function checkTemplates(dir: string): Promise<string[]> {
    const config = await loadConfig(dir);
    const files = await readdir(dir);
    const templateNames = files.flatMap((file) => /^\.env\.(.*)\.example$/s.exec(file)?.slice(1) ?? []);
    const names =
        'environments' in config ? [...new Set([...Object.keys(config.environments), ...templateNames])] : [undefined];
    const nameAsValue: FetchParameters = (parameters) =>
        Promise.resolve(new Map(parameters.map((name) => [name, name])));

    return Promise.all(
        names.map(async (name) => {
            const selected = selectEnvironment(config, name);

            try {
                await buildText(dir, config.product, selected, nameAsValue);
            } catch (error) {
                // Several templates are checked at once, so each error names its own.
                if (error instanceof BuildDotenvError && !error.message.includes(selected.templateFile)) {
                    throw new BuildDotenvError(`${selected.templateFile}: ${error.message}`);
                }

                throw error;
            }

            return selected.templateFile;
        })
    );
}
