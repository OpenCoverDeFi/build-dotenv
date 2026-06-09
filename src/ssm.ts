import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { BuildDotenvError } from './errors.js';
import type { EnvKey, EnvValue, EnvVar } from './types.js';

const BATCH_SIZE = 10;

async function fetchSsm(
    ssmClient: SSMClient,
    product: string,
    mappings: readonly EnvVar[]
): Promise<readonly EnvVar[]> {
    const toSsmKey = (parameter: EnvValue): string => `${product}-${parameter}`;
    const names = mappings.map(([, parameter]) => toSsmKey(parameter));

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

    return mappings.map(([envKey, parameter]): EnvVar => {
        const name = toSsmKey(parameter);
        const value = valueByName[name];

        if (value == null) {
            throw new BuildDotenvError(`SSM parameter ${name} did not resolve a value for ${envKey}`);
        }

        return [envKey, value];
    });
}

async function batch(ssmClient: SSMClient, product: string, mappings: readonly EnvVar[]): Promise<readonly EnvVar[]> {
    const batches = Array.from({ length: Math.ceil(mappings.length / BATCH_SIZE) }, (_, i) =>
        mappings.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE)
    );
    const results = await Promise.all(batches.map((batch) => fetchSsm(ssmClient, product, batch)));
    return results.flat();
}

function assertUniqueSsm(mappings: readonly EnvVar[]): void {
    const envKeysByParameter = mappings.reduce<Record<EnvValue, EnvKey[]>>((acc, [envKey, parameter]) => {
        return { ...acc, [parameter]: [...(acc[parameter] ?? []), envKey] };
    }, {});

    const duplicates = Object.entries(envKeysByParameter).flatMap(([parameter, envKeys]) => {
        return envKeys.length > 1 ? [`${parameter}: ${envKeys.join(', ')}`] : [];
    });

    if (duplicates.length > 0) {
        throw new BuildDotenvError(`SSM parameters mapped to multiple env keys: ${duplicates.join('; ')}`);
    }
}

type ResolveSsmOptions = {
    readonly ssmClient?: SSMClient;
    readonly product: string;
    readonly mappings: readonly EnvVar[];
};

export async function resolveSsm({
    ssmClient = new SSMClient(),
    product,
    mappings,
}: ResolveSsmOptions): Promise<readonly EnvVar[]> {
    if (mappings.length === 0) {
        return [];
    }

    assertUniqueSsm(mappings);

    return batch(ssmClient, product, mappings);
}
