import { readFile } from 'node:fs/promises';

import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { parse } from 'dotenv';

import { checkName } from './dotenv.js';
import { BuildDotenvError } from './errors.js';
import type { SsmParameter, Template, Variables } from './types.js';

const SSM_PREFIX = 'ssm:';
const SSM_BATCH_SIZE = 10; // The most names one GetParameters call takes.

// SSM answers in well under a second. An attempt without an answer in 10 s, or whose answer stalls, is tried again on a
// new connection, up to three attempts, so that a hung SSM cannot hold a deploy.
const SSM_ATTEMPT_TIMEOUT_MS = 10_000;

// What stands before `=`, or before `:`, which dotenv takes too, on every line that is not a comment. Without a word,
// dotenv skips a line with a bad name and keeps the last of two values.
const ASSIGNMENT = /^(?!\s*#)\s*(?:export\s+)?([^=\n]*?)(?:\s*=|:\s)/gm;

async function readText(file: string): Promise<string> {
    try {
        return await readFile(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new BuildDotenvError(`Template not found: ${file}`);
        }

        throw error;
    }
}

// The characters SSM takes in a name without a path. GetParameters refuses any other.
function toSsmParameter(name: string, ssmParameter: string): SsmParameter {
    if (!/^[\w.-]+$/.test(ssmParameter)) {
        throw new BuildDotenvError(
            `${name}: "${SSM_PREFIX}${ssmParameter}" is not an SSM parameter name: use letters, digits, _, . and -`
        );
    }

    return { ssmParameter };
}

export async function readTemplate(file: string): Promise<Template> {
    const text = await readText(file);
    const names = Array.from(text.matchAll(ASSIGNMENT), ([, name]) => name);

    for (const name of names) {
        checkName(name);
    }

    const twice = new Set(names.filter((name, index) => names.indexOf(name) !== index));

    if (twice.size > 0) {
        throw new BuildDotenvError(`${file} sets a variable twice: ${[...twice].join(', ')}`);
    }

    return Object.fromEntries(
        Object.entries(parse(text)).map(([name, value]) => [
            name,
            value.startsWith(SSM_PREFIX) ? toSsmParameter(name, value.slice(SSM_PREFIX.length)) : value,
        ])
    );
}

/**
Answers SSM parameter names with their values. A name without a value is missing.
*/
export type FetchParameters = (
    names: readonly string[]
) => Promise<ReadonlyMap<string | undefined, string | undefined>>;

const fetchFromSsm: FetchParameters = async (names) => {
    const ssmClient = new SSMClient({
        maxAttempts: 3,
        requestHandler: {
            requestTimeout: SSM_ATTEMPT_TIMEOUT_MS,
            throwOnRequestTimeout: true,
            socketTimeout: SSM_ATTEMPT_TIMEOUT_MS,
        },
    });
    const batches = Array.from({ length: Math.ceil(names.length / SSM_BATCH_SIZE) }, (_, index) =>
        names.slice(index * SSM_BATCH_SIZE, (index + 1) * SSM_BATCH_SIZE)
    );
    try {
        const results = await Promise.all(
            batches.map((Names) => ssmClient.send(new GetParametersCommand({ Names, WithDecryption: true })))
        );

        return new Map(results.flatMap(({ Parameters = [] }) => Parameters.map(({ Name, Value }) => [Name, Value])));
    } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
            throw new BuildDotenvError(`Could not fetch the SSM parameters: ${error.message}`);
        }

        throw error;
    }
};

/**
Fetches the template's secrets and returns every value, in the template's order.
*/
export async function resolveTemplate(
    template: Template,
    product: string,
    fetchParameters: FetchParameters = fetchFromSsm
): Promise<Variables> {
    const fullName = ({ ssmParameter }: SsmParameter): string => `${product}-${ssmParameter}`;
    const names = Object.values(template)
        .filter((value) => typeof value !== 'string')
        .map((value) => fullName(value));
    const parameters = await fetchParameters([...new Set(names)]);

    const variables: Record<string, string> = {};
    const missing: string[] = [];

    for (const [name, value] of Object.entries(template)) {
        if (typeof value === 'string') {
            variables[name] = value;
            continue;
        }

        const parameter = fullName(value);
        const secret = parameters.get(parameter);

        if (secret === undefined) {
            missing.push(`${name} (${parameter})`);
        } else {
            variables[name] = secret;
        }
    }

    if (missing.length > 0) {
        throw new BuildDotenvError(`SSM parameters not found: ${missing.join(', ')}`);
    }

    return variables;
}
