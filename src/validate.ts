import type { ZodObject } from "zod";

import type { EnvEntry, Result, ValidationFailure } from "./types.js";

export function getRequiredKeys(schema: ZodObject): readonly string[] {
    return Object.keys(schema.shape).filter(
        (key) => !(schema.shape[key] as { isOptional: () => boolean }).isOptional(),
    );
}

export function checkMissingKeys(requiredKeys: readonly string[], presentKeys: readonly string[]): readonly string[] {
    const present = new Set(presentKeys);
    return requiredKeys.filter((k) => !present.has(k));
}

export function validateEntries(
    schema: ZodObject,
    entries: readonly EnvEntry[],
): Result<Record<string, string>, ValidationFailure> {
    const missing = checkMissingKeys(
        getRequiredKeys(schema),
        entries.map((e) => e.key),
    );

    if (missing.length > 0) {
        return { ok: false, error: { kind: "missing", keys: missing } };
    }

    const record = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    const result = schema.loose().safeParse(record);

    if (!result.success) {
        const issues = result.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
        }));
        return { ok: false, error: { kind: "schema", issues } };
    }

    return { ok: true, value: record };
}
