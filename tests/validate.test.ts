import { describe, it, expect } from "vitest";
import { z } from "zod";

import { checkMissingKeys, getRequiredKeys, validateRecord } from "@/validate.js";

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

describe("validateRecord", () => {
    it("returns success for valid record", () => {
        const schema = z.object({ FOO: z.string() });
        expect(validateRecord(schema, { FOO: "bar" })).toEqual({ success: true });
    });

    it("returns issues for invalid record", () => {
        const schema = z.object({ PORT: z.coerce.number() });
        const result = validateRecord(schema, { PORT: "not-a-number" });
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.issues.length).toBeGreaterThan(0);
        }
    });

    it("allows extra keys via passthrough", () => {
        const schema = z.object({ FOO: z.string() });
        expect(validateRecord(schema, { FOO: "bar", EXTRA: "val" })).toEqual({ success: true });
    });
});
