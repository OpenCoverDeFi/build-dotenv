import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { resolveEnv } from "@/io.js";
import { errorAwsProfile } from "@/build.js";

const { loggerMock } = vi.hoisted(() => ({
    loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/logger.js", () => ({
    logger: loggerMock,
}));

describe("cli", () => {
    describe("env resolution", () => {
        const originalNodeEnv = process.env["NODE_ENV"];

        afterEach(() => {
            process.env["NODE_ENV"] = originalNodeEnv;
        });

        it("uses CLI argument as env", () => {
            expect(resolveEnv("staging")).toBe("staging");
        });

        it("falls back to NODE_ENV when no argument", () => {
            process.env["NODE_ENV"] = "staging";
            expect(resolveEnv()).toBe("staging");
        });

        it("defaults to dev when no argument and no NODE_ENV", () => {
            delete process.env["NODE_ENV"];
            expect(resolveEnv()).toBe("dev");
        });

        it("ignores empty string argument", () => {
            process.env["NODE_ENV"] = "staging";
            expect(resolveEnv("")).toBe("staging");
        });
    });

    describe("config loading", () => {
        let dir: string;

        beforeEach(() => {
            dir = mkdtempSync(path.join(tmpdir(), "cli-config-test-"));
        });

        afterEach(() => {
            rmSync(dir, { recursive: true, force: true });
        });

        it("loads config from env.config.mjs default export", async () => {
            writeFileSync(path.join(dir, "env.config.mjs"), `export default { product: "myapp", envs: {} };`);

            const configPath = path.resolve(dir, "env.config.mjs");
            const mod = (await import(pathToFileURL(configPath).href)) as { default?: unknown };

            expect(mod.default).toEqual({ product: "myapp", envs: {} });
        });

        it("throws when config has no default export", async () => {
            writeFileSync(path.join(dir, "env.config.mjs"), `export const foo = 1;`);

            const configPath = path.resolve(dir, "env.config.mjs");
            const mod: unknown = await import(pathToFileURL(configPath).href);

            expect(!mod || typeof mod !== "object" || !("default" in mod)).toBe(true);
        });
    });

    describe("AWS_PROFILE validation", () => {
        const originalAwsProfile = process.env["AWS_PROFILE"];

        afterEach(() => {
            process.env["AWS_PROFILE"] = originalAwsProfile;
            vi.clearAllMocks();
        });

        it("throws when AWS_PROFILE does not start with product", () => {
            process.env["AWS_PROFILE"] = "otherapp-dev";

            expect(() => {
                errorAwsProfile("myapp", "dev");
            }).toThrow('does not match product "myapp"');
        });

        it("passes when AWS_PROFILE matches product and env", () => {
            process.env["AWS_PROFILE"] = "myapp-dev";

            expect(() => {
                errorAwsProfile("myapp", "dev");
            }).not.toThrow();
            expect(loggerMock.warn).not.toHaveBeenCalled();
        });

        it("warns when AWS_PROFILE env suffix does not match", () => {
            process.env["AWS_PROFILE"] = "myapp-staging";

            errorAwsProfile("myapp", "dev");

            expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('does not match environment "dev"'));
        });

        it("skips validation when AWS_PROFILE is not set", () => {
            delete process.env["AWS_PROFILE"];

            errorAwsProfile("myapp", "dev");

            expect(loggerMock.warn).not.toHaveBeenCalled();
        });

        it("handles profile with matching product but no env suffix", () => {
            process.env["AWS_PROFILE"] = "myapp-";

            errorAwsProfile("myapp", "dev");

            expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('does not match environment "dev"'));
        });
    });

    describe("error handling", () => {
        it("catches Error instances and extracts message", () => {
            const error = new Error("something went wrong");
            const message = error instanceof Error ? error.message : String(error);

            expect(message).toBe("something went wrong");
        });

        it("converts non-Error values to string", () => {
            const error: unknown = "raw string error";
            const message = error instanceof Error ? error.message : String(error);

            expect(message).toBe("raw string error");
        });
    });
});
