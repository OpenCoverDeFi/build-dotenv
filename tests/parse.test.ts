import { describe, it, expect } from "vitest";

import { classifyEntries, mergeEntries } from "@/parse.js";
import { EnvType } from "@/types.js";

describe("classifyEntries", () => {
    it("classifies plain values as FILE entries", () => {
        const result = classifyEntries({ FOO: "bar", BAZ: "qux" });
        expect(result.fileEntries).toEqual([
            { key: "FOO", value: "bar", type: EnvType.FILE },
            { key: "BAZ", value: "qux", type: EnvType.FILE },
        ]);
        expect(result.ssmRefs).toEqual([]);
    });

    it("classifies ssm: prefixed values as SSM refs", () => {
        const result = classifyEntries({ DATABASE_URL: "ssm:db-url-dev" });
        expect(result.ssmRefs).toEqual([{ key: "DATABASE_URL", value: "db-url-dev", type: EnvType.SSM }]);
        expect(result.fileEntries).toEqual([]);
    });

    it("splits mixed entries", () => {
        const result = classifyEntries({
            PORT: "3000",
            DATABASE_URL: "ssm:db-url-dev",
        });
        expect(result.fileEntries).toEqual([{ key: "PORT", value: "3000", type: EnvType.FILE }]);
        expect(result.ssmRefs).toEqual([{ key: "DATABASE_URL", value: "db-url-dev", type: EnvType.SSM }]);
    });

    it("returns empty arrays for empty input", () => {
        const result = classifyEntries({});
        expect(result.fileEntries).toEqual([]);
        expect(result.ssmRefs).toEqual([]);
    });
});

describe("mergeEntries", () => {
    it("combines file, ssm, and config entries", () => {
        const result = mergeEntries(
            [{ key: "FOO", value: "bar", type: EnvType.FILE }],
            [{ key: "DB", value: "pg://host", type: EnvType.SSM }],
            { UID: "1000" },
        );
        expect(result).toEqual([
            { key: "FOO", value: "bar", type: EnvType.FILE },
            { key: "DB", value: "pg://host", type: EnvType.SSM },
            { key: "UID", value: "1000", type: EnvType.CONFIG },
        ]);
    });

    it("handles empty inputs", () => {
        expect(mergeEntries([], [], {})).toEqual([]);
    });
});
