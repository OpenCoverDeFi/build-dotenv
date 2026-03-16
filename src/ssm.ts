import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";

import { logger } from "./logger.js";

const BATCH_SIZE = 10;

export type SsmMapping = Readonly<{
    envKey: string;
    paramName: string;
}>;

export type SsmParam = Readonly<{
    key: string;
    value: string;
}>;

async function fetchBatch(client: SSMClient, names: string[]): Promise<SsmParam[]> {
    const result = await client.send(new GetParametersCommand({ Names: names, WithDecryption: true }));

    const invalid = result.InvalidParameters ?? [];
    if (invalid.length > 0) {
        throw new Error(`Invalid SSM parameters: ${invalid.join(", ")}`);
    }

    return (result.Parameters ?? []).flatMap((p) => {
        if (p.Name && p.Value != null) {
            return [{ key: p.Name, value: p.Value }];
        }
        logger.warn(`SSM parameter missing Name or Value: ${p.Name ?? "(unknown)"}`);
        return [];
    });
}

async function fetchAllBatched(
    client: SSMClient,
    product: string,
    mappings: readonly SsmMapping[],
): Promise<readonly SsmParam[]> {
    const ssmNames = mappings.map((m) => `${product}-${m.paramName}`);
    const envKeyBySsmName: Record<string, string> = Object.fromEntries(
        mappings.map((m) => [`${product}-${m.paramName}`, m.envKey]),
    );

    const batches = Array.from({ length: Math.ceil(ssmNames.length / BATCH_SIZE) }, (_, i) =>
        ssmNames.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
    );

    const results = await Promise.all(batches.map((batch) => fetchBatch(client, batch)));
    return results.flat().map((p) => ({
        key: envKeyBySsmName[p.key] ?? p.key,
        value: p.value,
    }));
}

export async function fetchSsmValues(product: string, mappings: readonly SsmMapping[]): Promise<readonly SsmParam[]> {
    logger.info(`AWS_PROFILE=${process.env["AWS_PROFILE"] ?? "(not set)"}`);

    if (mappings.length === 0) return [];

    return fetchAllBatched(new SSMClient(), product, mappings);
}
