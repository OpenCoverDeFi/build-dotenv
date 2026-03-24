import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { parse } from "envfile";

import { buildDotenv } from "@/build.js";
import { defineEnvSchema } from "@/config.js";
import type { ResolvedConfig } from "@/types.js";
import type { EnvInput } from "@/io.js";

const { loggerMock } = vi.hoisted(() => ({
    loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/logger.js", () => ({
    logger: loggerMock,
}));

const sendMock = vi.fn();

vi.mock("@aws-sdk/client-ssm", () => ({
    SSMClient: class {
        public send = sendMock;
    },
    GetParametersCommand: class {
        constructor(public input: unknown) {}
    },
}));

const test$ = {
    config: undefined as unknown as ResolvedConfig,
    env: "dev",
    dir: "",
    example: {} as Record<string, string>,
};

vi.mock("@/io.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/io.js")>()),
    loadEnvInputs: (): Promise<EnvInput> =>
        Promise.resolve({ env: test$.env, dir: test$.dir, config: test$.config, example: test$.example }),
}));

function setup(config: ResolvedConfig, example: string, env = "dev"): void {
    test$.config = config;
    test$.env = env;
    test$.example = parse(example);
}

describe("buildDotenv", () => {
    const originalAwsProfile = process.env["AWS_PROFILE"];

    beforeEach(() => {
        test$.dir = mkdtempSync(path.join(tmpdir(), "config-test-"));
        test$.env = "dev";
        test$.example = {};
        delete process.env["AWS_PROFILE"];
        vi.clearAllMocks();
    });

    afterEach(() => {
        rmSync(test$.dir, { recursive: true, force: true });
        process.env["AWS_PROFILE"] = originalAwsProfile;
    });

    it("writes .env from example file with schema validation", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string(), BAZ: z.string() }) } },
            }),
            "FOO=bar\nBAZ=qux\n",
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("FOO=bar");
        expect(env).toContain("BAZ=qux");
    });

    it("resolves SSM refs and writes .env", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ DATABASE_URL: z.string(), PORT: z.string() }) } },
            }),
            "DATABASE_URL=ssm:db-url-dev\nPORT=3000\n",
        );

        sendMock.mockResolvedValueOnce({
            Parameters: [{ Name: "myapp-db-url-dev", Value: "postgres://localhost/db" }],
            InvalidParameters: [],
        });

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("DATABASE_URL=postgres://localhost/db");
        expect(env).toContain("PORT=3000");
    });

    it("calls SSM with correct parameter names", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ DATABASE_URL: z.string(), API_KEY: z.string() }) } },
            }),
            "DATABASE_URL=ssm:db-url-dev\nAPI_KEY=ssm:api-key-dev\n",
        );

        sendMock.mockResolvedValueOnce({
            Parameters: [
                { Name: "myapp-db-url-dev", Value: "pg://host/db" },
                { Name: "myapp-api-key-dev", Value: "secret" },
            ],
            InvalidParameters: [],
        });

        await buildDotenv();

        expect(sendMock).toHaveBeenCalledTimes(1);
        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("DATABASE_URL=pg://host/db");
        expect(env).toContain("API_KEY=secret");
    });

    it("throws when env is not in config", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string() }) } },
            }),
            "",
            "prod",
        );

        await expect(buildDotenv()).rejects.toThrow('Environment "prod" not found in config');
    });

    it("throws when schema keys missing in file", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string(), BAR: z.string() }) } },
            }),
            "FOO=bar\n",
        );

        await expect(buildDotenv()).rejects.toThrow("Keys missing in .env.dev.example: BAR");
    });

    it("merges user-supplied values into .env", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: {
                    dev: {
                        schema: z.object({ FOO: z.string(), POSTGRES_UID: z.string() }),
                        derived: { POSTGRES_UID: "1000" },
                    },
                },
            }),
            "FOO=bar\n",
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("FOO=bar");
        expect(env).toContain("POSTGRES_UID=1000");
    });

    it("allows missing optional schema keys", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string(), BAR: z.string().optional() }) } },
            }),
            "FOO=bar\n",
        );

        await expect(buildDotenv()).resolves.toBeUndefined();
    });

    it("allows missing defaulted schema keys", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string(), BAR: z.string().default("fallback") }) } },
            }),
            "FOO=bar\n",
        );

        await expect(buildDotenv()).resolves.toBeUndefined();
    });

    it("throws on Zod validation failure", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ PORT: z.coerce.number() }) } },
            }),
            "PORT=not-a-number\n",
        );

        await expect(buildDotenv()).rejects.toThrow("Validation failed");
    });

    it("does not call SSM when no ssm: prefixes", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string() }) } },
            }),
            "FOO=bar\n",
        );

        await buildDotenv();

        expect(sendMock).not.toHaveBeenCalled();
    });

    it("preserves shell variable references in values", async () => {
        setup(
            defineEnvSchema({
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
            }),
            [
                "POSTGRES_HOST=localhost",
                "POSTGRES_DB=mydb",
                "POSTGRES_USER=user",
                "POSTGRES_PWD=pass",
                "POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}",
            ].join("\n"),
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain(
            "POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}",
        );
    });

    it("sorts output alphabetically", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ ZEBRA: z.string(), ALPHA: z.string(), MIDDLE: z.string() }) } },
            }),
            "ZEBRA=z\nALPHA=a\nMIDDLE=m\n",
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        const keys = env
            .split("\n")
            .filter((l) => l.includes("="))
            .map((l) => l.split("=")[0]);
        expect(keys).toEqual(["ALPHA", "MIDDLE", "PRODUCT", "ZEBRA"]);
    });

    it("includes PRODUCT from config in output", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string() }) } },
            }),
            "FOO=bar\n",
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("PRODUCT=myapp");
    });

    it("writes empty file for no envs", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({}) } },
            }),
            "",
        );

        await buildDotenv();

        const content = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(content).toBe("PRODUCT=myapp\n");
    });

    it("warns when derived value overrides file key", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string() }), derived: { FOO: "overridden" } } },
            }),
            "FOO=original\n",
        );

        await buildDotenv();

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('overrides key "FOO"'));
        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("FOO=overridden");
    });

    it("warns when PRODUCT key exists in example file", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ PRODUCT: z.string() }) } },
            }),
            "PRODUCT=old\n",
        );

        await buildDotenv();

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('overrides key "PRODUCT"'));
        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("PRODUCT=myapp");
    });

    it("writes .env with restricted permissions (0o600)", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string() }) } },
            }),
            "FOO=bar\n",
        );

        await buildDotenv();

        const stats = statSync(path.join(test$.dir, ".env"));
        const mode = stats.mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it("tightens permissions on an existing .env file", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ FOO: z.string() }) } },
            }),
            "FOO=bar\n",
        );

        const envPath = path.join(test$.dir, ".env");
        writeFileSync(envPath, "FOO=old\n", { mode: 0o644 });
        chmodSync(envPath, 0o644);

        await buildDotenv();

        const stats = statSync(envPath);
        const mode = stats.mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it("handles values with equals signs", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ CONNECTION: z.string() }) } },
            }),
            "CONNECTION=host=localhost;port=5432\n",
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("CONNECTION=host=localhost;port=5432");
    });

    it("handles values with quotes", async () => {
        setup(
            defineEnvSchema({
                product: "myapp",
                envs: { dev: { schema: z.object({ MSG: z.string() }) } },
            }),
            'MSG="hello world"\n',
        );

        await buildDotenv();

        const env = readFileSync(path.join(test$.dir, ".env"), "utf8");
        expect(env).toContain("MSG=");
    });
});
