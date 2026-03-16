import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";

import { logger } from "./logger.js";

// AWS GetParameters API limit
const BATCH_SIZE = 10;

export type SsmMapping = Readonly<{
    envKey: string;
    paramName: string;
}>;

export type SsmParam = Readonly<{
    key: string;
    value: string;
}>;

function toBatches<T>(items: readonly T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
        items.slice(i * size, (i + 1) * size),
    );
}

export async function fetchSsmValues(product: string, mappings: readonly SsmMapping[]): Promise<readonly SsmParam[]> {
    logger.info(`AWS_PROFILE=${process.env["AWS_PROFILE"] ?? "(not set)"}`);

    if (mappings.length === 0) return [];

    const envKeyBySsmName: Record<string, string> = Object.fromEntries(
        mappings.map((m) => [`${product}-${m.paramName}`, m.envKey]),
    );

    const client = new SSMClient();
    const batches = toBatches(mappings, BATCH_SIZE);

    const results = await Promise.all(
        batches.map(async (batch) => {
            const names = batch.map((m) => `${product}-${m.paramName}`);
            const result = await client.send(new GetParametersCommand({ Names: names, WithDecryption: true }));

            const invalid = result.InvalidParameters ?? [];
            if (invalid.length > 0) {
                throw new Error(`Invalid SSM parameters: ${invalid.join(", ")}`);
            }

            const params = result.Parameters ?? [];
            if (params.length === 0) {
                throw new Error(`SSM parameters not found: ${names.join(", ")}`);
            }

            return params.flatMap((p) => {
                if (p.Name && p.Value != null) {
                    return [{ key: envKeyBySsmName[p.Name], value: p.Value }];
                }
                logger.warn(`SSM parameter missing Name or Value: ${p.Name ?? "(unknown)"}`);
                return [];
            });
        }),
    );

    return results.flat();
}
