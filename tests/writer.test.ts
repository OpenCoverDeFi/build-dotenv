import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { writeEnvFile, type EnvEntry } from "../src/writer.js";

describe("writeEnvFile", () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "writer-test-"));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it("writes entries to .env file", () => {
        const entries: EnvEntry[] = [
            { key: "FOO", value: "bar", source: "file" },
            { key: "BAZ", value: "qux", source: "ssm" },
        ];

        writeEnvFile(dir, entries);

        const content = readFileSync(join(dir, ".env"), "utf-8");
        expect(content).toContain("FOO=bar");
        expect(content).toContain("BAZ=qux");
    });

    it("writes empty file for no entries", () => {
        writeEnvFile(dir, []);

        const content = readFileSync(join(dir, ".env"), "utf-8");
        expect(content).toBe("");
    });
});
