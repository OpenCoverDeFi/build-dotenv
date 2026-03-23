import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";

import { buildDotenv } from "@/build.js";
import { defineEnvSchema } from "@/config.js";
import { EnvType } from "@/types.js";

vi.mock("@/logger.js", () => ({
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { fetchSsmMock } = vi.hoisted(() => ({
    fetchSsmMock: vi.fn<typeof import("@/ssm.js").fetchSsmValues>(),
}));

vi.mock("@/ssm.js", () => ({
    fetchSsmValues: fetchSsmMock,
}));

describe("buildDotenv", () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), "config-test-"));
        vi.clearAllMocks();
        fetchSsmMock.mockResolvedValue([]);
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it("writes .env from example file with schema validation", async () => {
        const config = defineEnvSchema({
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

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\nBAZ=qux\n");

        await buildDotenv(config, "dev", dir);

        const env = readFileSync(path.join(dir, ".env"), "utf8");
        expect(env).toContain("FOO=bar");
        expect(env).toContain("BAZ=qux");
    });

    it("resolves SSM refs and writes .env", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        DATABASE_URL: z.string(),
                        PORT: z.string(),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "DATABASE_URL=ssm:db-url-dev\nPORT=3000\n");

        fetchSsmMock.mockResolvedValueOnce([
            { key: "DATABASE_URL", value: "postgres://localhost/db", type: EnvType.SSM },
        ]);

        await buildDotenv(config, "dev", dir);

        const env = readFileSync(path.join(dir, ".env"), "utf8");
        expect(env).toContain("DATABASE_URL=postgres://localhost/db");
        expect(env).toContain("PORT=3000");
    });

    it("passes correct product and mappings to fetchSsmValues", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        DATABASE_URL: z.string(),
                        API_KEY: z.string(),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "DATABASE_URL=ssm:db-url-dev\nAPI_KEY=ssm:api-key-dev\n");

        fetchSsmMock.mockResolvedValueOnce([
            { key: "DATABASE_URL", value: "pg://host/db", type: EnvType.SSM },
            { key: "API_KEY", value: "secret", type: EnvType.SSM },
        ]);

        await buildDotenv(config, "dev", dir);

        expect(fetchSsmMock).toHaveBeenCalledWith("myapp", [
            { key: "DATABASE_URL", value: "db-url-dev", type: EnvType.SSM },
            { key: "API_KEY", value: "api-key-dev", type: EnvType.SSM },
        ]);
    });

    it("throws when env is not in config", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({ FOO: z.string() }),
                },
            },
        });

        await expect(buildDotenv(config, "prod", dir)).rejects.toThrow('Environment "prod" not found in config');
    });

    it("throws when example file is missing", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({ FOO: z.string() }),
                },
            },
        });

        await expect(buildDotenv(config, "dev", dir)).rejects.toThrow("Example file not found");
    });

    it("throws when schema keys missing in file", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        FOO: z.string(),
                        BAR: z.string(),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\n");

        await expect(buildDotenv(config, "dev", dir)).rejects.toThrow("Keys missing in .env.dev.example: BAR");
    });

    it("merges user-supplied values into .env", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        FOO: z.string(),
                        POSTGRES_UID: z.string(),
                    }),
                    derived: { POSTGRES_UID: "1000" },
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\n");

        await buildDotenv(config, "dev", dir);

        const env = readFileSync(path.join(dir, ".env"), "utf8");
        expect(env).toContain("FOO=bar");
        expect(env).toContain("POSTGRES_UID=1000");
    });

    it("allows missing optional schema keys", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        FOO: z.string(),
                        BAR: z.string().optional(),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\n");

        await expect(buildDotenv(config, "dev", dir)).resolves.toBeUndefined();
    });

    it("allows missing defaulted schema keys", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        FOO: z.string(),
                        BAR: z.string().default("fallback"),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\n");

        await expect(buildDotenv(config, "dev", dir)).resolves.toBeUndefined();
    });

    it("throws on Zod validation failure", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        PORT: z.coerce.number(),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "PORT=not-a-number\n");

        await expect(buildDotenv(config, "dev", dir)).rejects.toThrow("Validation failed");
    });

    it("passes empty ssmRefs when no ssm: prefixes", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({ FOO: z.string() }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\n");

        await buildDotenv(config, "dev", dir);

        expect(fetchSsmMock).toHaveBeenCalledWith("myapp", []);
    });

    it("preserves shell variable references in values", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        POSTGRES_DB: z.string(),
                        POSTGRES_HOST: z.string(),
                        POSTGRES_PWD: z.string(),
                        POSTGRES_URL: z.string(),
                        POSTGRES_USER: z.string(),
                    }),
                },
            },
        });

        writeFileSync(
            path.join(dir, ".env.dev.example"),
            [
                "POSTGRES_HOST=localhost",
                "POSTGRES_DB=mydb",
                "POSTGRES_USER=user",
                "POSTGRES_PWD=pass",
                "POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}",
            ].join("\n"),
        );

        await buildDotenv(config, "dev", dir);

        const env = readFileSync(path.join(dir, ".env"), "utf8");
        expect(env).toContain(
            "POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}",
        );
    });

    it("sorts entries alphabetically in output", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        ZEBRA: z.string(),
                        ALPHA: z.string(),
                        MIDDLE: z.string(),
                    }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "ZEBRA=z\nALPHA=a\nMIDDLE=m\n");

        await buildDotenv(config, "dev", dir);

        const env = readFileSync(path.join(dir, ".env"), "utf8");
        const keys = env
            .split("\n")
            .filter((l) => l.includes("="))
            .map((l) => l.split("=")[0]);
        expect(keys).toEqual(["ALPHA", "MIDDLE", "PRODUCT", "ZEBRA"]);
    });

    it("includes PRODUCT from config in output", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({ FOO: z.string() }),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "FOO=bar\n");

        await buildDotenv(config, "dev", dir);

        const env = readFileSync(path.join(dir, ".env"), "utf8");
        expect(env).toContain("PRODUCT=myapp");
    });

    it("writes empty file for no entries", async () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({}),
                },
            },
        });

        writeFileSync(path.join(dir, ".env.dev.example"), "");
        await buildDotenv(config, "dev", dir);

        const content = readFileSync(path.join(dir, ".env"), "utf8");
        expect(content).toBe("PRODUCT=myapp\n");
    });
});
