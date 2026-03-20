import type { ZodObject } from "zod";

export function getRequiredKeys(schema: ZodObject): readonly string[] {
    const schemaShape = schema.shape as Record<string, { safeParse: (value: unknown) => { success: boolean } }>;
    return Object.entries(schemaShape)
        .filter(([, fieldSchema]) => !fieldSchema.safeParse(undefined).success)
        .map(([key]) => key);
}

export function checkMissingKeys(requiredKeys: readonly string[], presentKeys: readonly string[]): readonly string[] {
    const present = new Set(presentKeys);
    return requiredKeys.filter((k) => !present.has(k));
}

export function validateRecord(
    schema: ZodObject,
    record: Record<string, string>,
): { success: true } | { success: false; issues: readonly { path: string; message: string }[] } {
    const result = schema.passthrough().safeParse(record);
    if (result.success) {
        return { success: true };
    }
    const issues = result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
    }));
    return { success: false, issues };
}
