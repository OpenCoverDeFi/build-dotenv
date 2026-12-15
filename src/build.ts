import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { loadConfig, selectEnvironment } from './config.js';
import { checkDotenv, formatDotenv, writeDotenv } from './dotenv.js';
import { BuildDotenvError } from './errors.js';
import { type FetchParameters, readTemplate, resolveTemplate } from './template.js';
import type { Config, Variables } from './types.js';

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
Builds the text of one environment's .env and returns it with the name of the template it used.
*/
async function buildText(
    dir: string,
    config: Config,
    environmentName?: string,
    fetchParameters?: FetchParameters
): Promise<Readonly<{ templateFile: string; text: string }>> {
    const { environment, templateFile } = selectEnvironment(config, environmentName);
    const { schema, derived = (): Variables => ({}) } = environment;

    const template = await readTemplate(path.join(dir, templateFile));
    const resolved = await resolveTemplate(template, config.product, fetchParameters);
    const withProduct = addVariables(resolved, { PRODUCT: config.product });
    const added = await runConfigCode('`derived`', () => derived(withProduct));
    const variables = addVariables(
        withProduct,
        await check(variablesSchema, added, '`derived` must return strings by name')
    );

    await check(schema, variables, `${templateFile} does not match the schema`);

    return { templateFile, text: formatDotenv(variables) };
}

/**
Builds the .env in a directory and returns the name of the template it used.
*/
export async function buildDotenv(dir: string, environmentName?: string): Promise<string> {
    await checkDotenv(dir);

    const { templateFile, text } = await buildText(dir, await loadConfig(dir), environmentName);

    await writeDotenv(dir, text);

    return templateFile;
}

/**
Builds the .env of every environment as buildDotenv does, with each SSM parameter's name as its value. An environment
is one in the config or one with a template, so a template whose environment is gone fails, as its deploy would. It
fetches and writes nothing, and returns the names of the templates it built.
*/
export async function checkTemplates(dir: string): Promise<string[]> {
    const config = await loadConfig(dir);
    const files = await readdir(dir);
    const templateNames = files.flatMap((file) => /^\.env\.(.+)\.example$/.exec(file)?.slice(1) ?? []);
    const names =
        'environments' in config ? [...new Set([...Object.keys(config.environments), ...templateNames])] : [undefined];
    const nameAsValue: FetchParameters = (parameters) =>
        Promise.resolve(new Map(parameters.map((name) => [name, name])));

    return Promise.all(
        names.map(async (name) => {
            const { templateFile } = await buildText(dir, config, name, nameAsValue);

            return templateFile;
        })
    );
}
