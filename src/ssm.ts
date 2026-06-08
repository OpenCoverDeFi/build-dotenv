import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";
import { logger } from "./logger.js";
import { BuildDotenvError } from "./errors.js";
import type { EnvVar } from "./types.js";

const BATCH_SIZE = 10;

async function fetchSsm(ssm: SSMClient, names: readonly string[]): Promise<Record<string, string>> {
    const result = await ssm.send(
        new GetParametersCommand({
            Names: [...names],
            WithDecryption: true,
        }),
    );
    const invalid = result.InvalidParameters ?? [];

    if (invalid.length > 0) {
        throw new BuildDotenvError(`Invalid SSM parameters: ${invalid.join(", ")}`);
    }

    const params = result.Parameters ?? [];

    if (params.length === 0) {
        throw new BuildDotenvError(`SSM parameters not found: ${names.join(", ")}`);
    }

    return Object.fromEntries(
        params.flatMap((p) => {
            const { Name: name, Value: value } = p;

            if (name && value != null) {
                return [[name, value]];
            }

            logger.warn(`SSM parameter missing Name or Value: ${name ?? "(unknown)"}`);
            return [];
        }),
    );
}

async function fetchBatches(ssm: SSMClient, names: readonly string[]): Promise<Record<string, string>> {
    const batches = Array.from({ length: Math.ceil(names.length / BATCH_SIZE) }, (_, i) =>
        names.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
    );
    const results = await Promise.all(batches.map((batch) => fetchSsm(ssm, batch)));
    return results.reduce<Record<string, string>>((acc, result) => ({ ...acc, ...result }), {});
}

function warnDuplicateSsmMappings(requests: readonly { envKey: string; ssmName: string }[]): void {
    const envKeysBySsmName = new Map<string, string[]>();

    for (const { envKey, ssmName } of requests) {
        envKeysBySsmName.set(ssmName, [...(envKeysBySsmName.get(ssmName) ?? []), envKey]);
    }

    for (const [ssmName, envKeys] of envKeysBySsmName) {
        if (envKeys.length > 1) {
            logger.warn(`SSM parameter ${ssmName} is mapped to multiple env keys: ${envKeys.join(", ")}`);
        }
    }
}

export async function fetchSsmValues(
    product: string,
    mappings: readonly EnvVar[],
    client?: SSMClient,
): Promise<readonly EnvVar[]> {
    if (mappings.length === 0) {
        return [];
    }

    const ssm = client ?? new SSMClient();
    const requests = mappings.map(([envKey, parameter]) => ({
        envKey,
        ssmName: `${product}-${parameter}`,
    }));
    warnDuplicateSsmMappings(requests);

    const valuesByName = await fetchBatches(
        ssm,
        requests.map(({ ssmName }) => ssmName),
    );
    return requests.flatMap(({ envKey, ssmName }): EnvVar[] => {
        const value = valuesByName[ssmName];
        return value == null ? [] : [[envKey, value]];
    });
}
