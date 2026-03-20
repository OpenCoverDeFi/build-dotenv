import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";

import { buildDotenv } from "@/build.js";
import { defineConfig } from "@/index.js";

vi.mock("@/logger.js", () => ({
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/ssm.js", () => ({
    fetchSsmValues: vi.fn().mockResolvedValue([]),
}));

describe("writeEnvFile", () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "writer-test-"));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it("writes entries to .env file", async () => {
        const config = defineConfig({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        FOO: z.string(),
                        BAZ: z.string(),
                    }),
                },
            },
        });

        writeFileSync(join(dir, ".env.dev.example"), "FOO=bar\nBAZ=qux\n");
        await buildDotenv(config, "dev", dir);

        const content = readFileSync(join(dir, ".env"), "utf-8");
        expect(content).toContain("FOO=bar");
        expect(content).toContain("BAZ=qux");
    });

    it("writes empty file for no entries", async () => {
        const config = defineConfig({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({}),
                },
            },
        });

        writeFileSync(join(dir, ".env.dev.example"), "");
        await buildDotenv(config, "dev", dir);

        const content = readFileSync(join(dir, ".env"), "utf-8");
        expect(content).toBe("");
    });
});
