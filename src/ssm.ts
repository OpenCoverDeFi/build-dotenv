import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { BuildDotenvError } from './errors.js';
import type { EnvValue, EnvVar } from './types.js';

const BATCH_SIZE = 10;

async function fetchSsm(ssmClient: SSMClient, product: string, envVars: readonly EnvVar[]): Promise<readonly EnvVar[]> {
    const toSsmParamName = (parameter: EnvValue): string => `${product}-${parameter}`;
    const names = envVars.map(([, parameter]) => toSsmParamName(parameter));

    const result = await ssmClient.send(new GetParametersCommand({ Names: names, WithDecryption: true }));

    const invalid = result.InvalidParameters ?? [];

    if (invalid.length > 0) {
        throw new BuildDotenvError(`Invalid SSM parameters: ${invalid.join(', ')}`);
    }

    const valueByName = (result.Parameters ?? []).reduce<Partial<Record<string, EnvValue>>>(
        (acc, { Name: name, Value: value }) => {
            if (name && value != null) {
                return { ...acc, [name]: value };
            }

            return acc;
        },
        {}
    );

    return envVars.map(([envKey, parameter]): EnvVar => {
        const name = toSsmParamName(parameter);
        const value = valueByName[name];

        if (value == null) {
            throw new BuildDotenvError(`SSM parameter ${name} did not resolve a value for ${envKey}`);
        }

        return [envKey, value];
    });
}

async function batch(ssmClient: SSMClient, product: string, envVars: readonly EnvVar[]): Promise<readonly EnvVar[]> {
    const batches = Array.from({ length: Math.ceil(envVars.length / BATCH_SIZE) }, (_, i) =>
        envVars.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE)
    );
    const results = await Promise.all(batches.map((batch) => fetchSsm(ssmClient, product, batch)));
    return results.flat();
}

export async function resolveSsm(options: {
    readonly ssmClient?: SSMClient;
    readonly product: string;
    readonly envVars: readonly EnvVar[];
}): Promise<readonly EnvVar[]> {
    const { ssmClient = new SSMClient(), product, envVars } = options;

    if (envVars.length === 0) {
        return [];
    }

    return batch(ssmClient, product, envVars);
}
