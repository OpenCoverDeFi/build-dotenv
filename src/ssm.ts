import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { BuildDotenvError } from './errors.js';
import type { EnvValue, EnvVar } from './types.js';

const BATCH_SIZE = 10;

async function fetchSsm(ssmClient: SSMClient, product: string, ssmKeys: readonly EnvVar[]): Promise<readonly EnvVar[]> {
    const toSsmKey = (parameter: EnvValue): string => `${product}-${parameter}`;
    const names = ssmKeys.map(([, parameter]) => toSsmKey(parameter));

    const result = await ssmClient.send(new GetParametersCommand({ Names: names, WithDecryption: true }));

    const invalid = result.InvalidParameters ?? [];

    if (invalid.length > 0) {
        throw new BuildDotenvError(`Invalid SSM parameters: ${invalid.join(', ')}`);
    }

    const valueByName = (result.Parameters ?? []).reduce<Record<string, EnvValue>>(
        (acc, { Name: name, Value: value }) => {
            if (name && value != null) {
                return { ...acc, [name]: value };
            }

            return acc;
        },
        {}
    );

    return ssmKeys.map(([envKey, parameter]): EnvVar => {
        const name = toSsmKey(parameter);
        const value = valueByName[name];

        if (value == null) {
            throw new BuildDotenvError(`SSM parameter ${name} did not resolve a value for ${envKey}`);
        }

        return [envKey, value];
    });
}

async function batch(ssmClient: SSMClient, product: string, ssmKeys: readonly EnvVar[]): Promise<readonly EnvVar[]> {
    const batches = Array.from({ length: Math.ceil(ssmKeys.length / BATCH_SIZE) }, (_, i) =>
        ssmKeys.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE)
    );
    const results = await Promise.all(batches.map((batch) => fetchSsm(ssmClient, product, batch)));
    return results.flat();
}

type ResolveSsmOptions = {
    readonly ssmClient?: SSMClient;
    readonly product: string;
} & ({ readonly ssmKeys: readonly EnvVar[] } | { readonly mappings: readonly EnvVar[] });

export async function resolveSsm(options: ResolveSsmOptions): Promise<readonly EnvVar[]> {
    const { ssmClient = new SSMClient(), product } = options;
    const ssmKeys = 'ssmKeys' in options ? options.ssmKeys : options.mappings;

    if (ssmKeys.length === 0) {
        return [];
    }

    return batch(ssmClient, product, ssmKeys);
}
