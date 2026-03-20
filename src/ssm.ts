import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";

import { SsmError } from "./errors.js";
import { logger } from "./logger.js";
import { EnvType, type SsmEnv } from "./types.js";

// AWS GetParameters API limit
const BATCH_SIZE = 10;

function toBatches<T>(items: readonly T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

export async function fetchSsmValues(
    product: string,
    mappings: readonly SsmEnv[],
    client?: SSMClient,
): Promise<readonly SsmEnv[]> {
    logger.info(`AWS_PROFILE=${process.env["AWS_PROFILE"] ?? "(not set)"}`);

    if (mappings.length === 0) return [];

    const envKeyBySsmName: Record<string, string> = Object.fromEntries(
        mappings.map((m) => [`${product}-${m.value}`, m.key]),
    );

    const ssm = client ?? new SSMClient();
    const batches = toBatches(mappings, BATCH_SIZE);

    const results = await Promise.all(
        batches.map(async (batch) => {
            const names = batch.map((m) => `${product}-${m.value}`);
            const result = await ssm.send(new GetParametersCommand({ Names: names, WithDecryption: true }));

            const invalid = result.InvalidParameters ?? [];
            if (invalid.length > 0) {
                throw new SsmError(invalid, "invalid");
            }

            const params = result.Parameters ?? [];
            if (params.length === 0) {
                throw new SsmError(names, "not_found");
            }

            return params.flatMap((p): SsmEnv[] => {
                if (p.Name && p.Value != null) {
                    return [{ key: envKeyBySsmName[p.Name], value: p.Value, type: EnvType.SSM }];
                }
                logger.warn(`SSM parameter missing Name or Value: ${p.Name ?? "(unknown)"}`);
                return [];
            });
        }),
    );

    return results.flat();
}
