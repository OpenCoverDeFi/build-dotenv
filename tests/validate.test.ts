import { describe, it, expect } from "vitest";
import { z } from "zod";

import { EnvType, type FileEnv } from "@/types.js";
import { checkMissingKeys, getRequiredKeys, validateEntries } from "@/validate.js";

const file = (key: string, value: string): FileEnv => ({ key, value, type: EnvType.FILE });

describe("getRequiredKeys", () => {
    it("returns required keys from schema", () => {
        const schema = z.object({ FOO: z.string(), BAR: z.string() });
        expect(getRequiredKeys(schema)).toEqual(["FOO", "BAR"]);
    });

    it("excludes optional keys", () => {
        const schema = z.object({ FOO: z.string(), BAR: z.string().optional() });
        expect(getRequiredKeys(schema)).toEqual(["FOO"]);
    });

    it("excludes defaulted keys", () => {
        const schema = z.object({ FOO: z.string(), BAR: z.string().default("fallback") });
        expect(getRequiredKeys(schema)).toEqual(["FOO"]);
    });

    it("returns empty array for empty schema", () => {
        expect(getRequiredKeys(z.object({}))).toEqual([]);
    });
});

describe("checkMissingKeys", () => {
    it("returns missing keys", () => {
        expect(checkMissingKeys(["FOO", "BAR", "BAZ"], ["FOO"])).toEqual(["BAR", "BAZ"]);
    });

    it("returns empty when all present", () => {
        expect(checkMissingKeys(["FOO"], ["FOO", "BAR"])).toEqual([]);
    });

    it("returns empty for empty required", () => {
        expect(checkMissingKeys([], ["FOO"])).toEqual([]);
    });
});

describe("validateEntries", () => {
    it("returns ok with record for valid entries", () => {
        const schema = z.object({ FOO: z.string() });
        const result = validateEntries(schema, [file("FOO", "bar")]);
        expect(result).toEqual({ ok: true, value: { FOO: "bar" } });
    });

    it("returns missing error when required keys absent", () => {
        const schema = z.object({ FOO: z.string(), BAR: z.string() });
        const result = validateEntries(schema, [file("FOO", "bar")]);
        expect(result).toEqual({ ok: false, error: { kind: "missing", keys: ["BAR"] } });
    });

    it("returns schema error for invalid values", () => {
        const schema = z.object({ PORT: z.coerce.number() });
        const result = validateEntries(schema, [file("PORT", "not-a-number")]);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.kind).toBe("schema");
        }
    });

    it("allows extra keys via loose", () => {
        const schema = z.object({ FOO: z.string() });
        const result = validateEntries(schema, [file("FOO", "bar"), file("EXTRA", "val")]);
        expect(result.ok).toBe(true);
    });
});
