import { readFile } from 'node:fs/promises';

import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { parse } from 'dotenv';

import { checkName } from './dotenv.js';
import { BuildDotenvError } from './errors.js';
import type { SsmParameter, Template, Variables } from './types.js';

const SSM_PREFIX = 'ssm:';
const SSM_BATCH_SIZE = 10; // The most names one GetParameters call takes.

// SSM answers in well under a second. An attempt that has not started to answer in 10 s is tried again on a new
// connection, up to three attempts in all, and the whole fetch, credential lookup included, gives up after 25 s, so that
// a hung SSM cannot hold a deploy.
const SSM_ATTEMPT_TIMEOUT_MS = 10_000;
const SSM_TIMEOUT_MS = 25_000;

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
            value.startsWith(SSM_PREFIX) ? { ssmParameter: value.slice(SSM_PREFIX.length) } : value,
        ])
    );
}

async function fetchParameters(
    names: readonly string[],
    ssmClient: SSMClient
): Promise<ReadonlyMap<string | undefined, string | undefined>> {
    const batches = Array.from({ length: Math.ceil(names.length / SSM_BATCH_SIZE) }, (_, index) =>
        names.slice(index * SSM_BATCH_SIZE, (index + 1) * SSM_BATCH_SIZE)
    );
    const timeout = new BuildDotenvError(
        `Timed out fetching the SSM parameters, with limits of ${String(SSM_ATTEMPT_TIMEOUT_MS / 1000)} s per attempt and ${String(SSM_TIMEOUT_MS / 1000)} s in all, credential lookup included`
    );
    let timer: NodeJS.Timeout | undefined;
    // Rejects on its own, as a stuck credential lookup or response would not notice an abort signal.
    const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(timeout);
        }, SSM_TIMEOUT_MS);
    });

    try {
        const results = await Promise.race([
            Promise.all(
                batches.map((Names) => ssmClient.send(new GetParametersCommand({ Names, WithDecryption: true })))
            ),
            timedOut,
        ]);

        return new Map(results.flatMap(({ Parameters = [] }) => Parameters.map(({ Name, Value }) => [Name, Value])));
    } catch (error) {
        // The SDK gives up before the deadline when an attempt failed fast or its retry quota is spent. It calls a reset
        // connection a TimeoutError too, but with its own code.
        throw (error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? timeout : error;
    } finally {
        clearTimeout(timer);
    }
}

/**
Fetches the template's secrets and returns every value, in the template's order.
*/
export async function resolveTemplate(
    template: Template,
    product: string,
    ssmClient: SSMClient = new SSMClient({
        maxAttempts: 3,
        requestHandler: { requestTimeout: SSM_ATTEMPT_TIMEOUT_MS, throwOnRequestTimeout: true },
    })
): Promise<Variables> {
    const fullName = ({ ssmParameter }: SsmParameter): string => `${product}-${ssmParameter}`;
    const names = Object.values(template)
        .filter((value) => typeof value !== 'string')
        .map((value) => fullName(value));
    const parameters = await fetchParameters([...new Set(names)], ssmClient);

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
