import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";

import { logger } from "./logger.js";
import { BuildDotenvError } from "./errors.js";
import type { EnvVar } from "./types.js";

const BATCH_SIZE = 10;

function toBatches<T>(items: readonly T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

export async function fetchSsmValues(
    product: string,
    mappings: readonly EnvVar[],
    client?: SSMClient,
): Promise<readonly EnvVar[]> {
    if (mappings.length === 0) return [];

    const envKeysBySsmName = mappings.reduce<Record<string, string[]>>((acc, [key, value]) => {
        const ssmName = `${product}-${value}`;
        return { ...acc, [ssmName]: [...(acc[ssmName] ?? []), key] };
    }, {});

    const ssm = client ?? new SSMClient();
    const batches = toBatches(mappings, BATCH_SIZE);

    const results = await Promise.all(
        batches.map(async (batch) => {
            const names = batch.map(([, value]) => `${product}-${value}`);
            const result = await ssm.send(new GetParametersCommand({ Names: names, WithDecryption: true }));

            const invalid = result.InvalidParameters ?? [];

            if (invalid.length > 0) {
                throw new BuildDotenvError(`Invalid SSM parameters: ${invalid.join(", ")}`);
            }

            const params = result.Parameters ?? [];

            if (params.length === 0) {
                throw new BuildDotenvError(`SSM parameters not found: ${names.join(", ")}`);
            }

            return params.flatMap((p): EnvVar[] => {
                const { Name: name, Value: value } = p;

                if (name && value != null) {
                    return (envKeysBySsmName[name] ?? []).map((key) => [key, value] as const);
                }

                logger.warn(`SSM parameter missing Name or Value: ${name ?? "(unknown)"}`);
                return [];
            });
        }),
    );

    return results.flat();
}
