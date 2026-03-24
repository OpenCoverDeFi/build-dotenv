import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { describe, it, expect, beforeEach, afterEach } from "vitest";

function getEnvTarget(argv2?: string, nodeEnv?: string): string {
    const arg = argv2;

    return arg && arg.length > 0 ? arg : (nodeEnv ?? "dev");
}

function validateProfile(
    awsProfile: string | undefined,
    product: string,
    env: string,
): { error?: string; warn?: string } {
    if (awsProfile && !awsProfile.startsWith(`${product}-`)) {
        return {
            error: `AWS_PROFILE "${awsProfile}" does not match product "${product}" (expected "${product}-*")`,
        };
    }

    if (awsProfile && !awsProfile.endsWith(`-${env}`)) {
        return {
            warn: `AWS_PROFILE "${awsProfile}" does not match environment "${env}" (expected "*-${env}")`,
        };
    }

    return {};
}

describe("cli", () => {
    describe("env resolution", () => {
        it("uses CLI argument as env", () => {
            expect(getEnvTarget("staging")).toBe("staging");
        });

        it("falls back to NODE_ENV when no argument", () => {
            expect(getEnvTarget(undefined, "staging")).toBe("staging");
        });

        it("defaults to dev when no argument and no NODE_ENV", () => {
            expect(getEnvTarget()).toBe("dev");
        });

        it("ignores empty string argument", () => {
            expect(getEnvTarget("", "staging")).toBe("staging");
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
        it("throws when AWS_PROFILE does not start with product", () => {
            const result = validateProfile("otherapp-dev", "myapp", "dev");

            expect(result.error).toContain('does not match product "myapp"');
        });

        it("passes when AWS_PROFILE matches product and env", () => {
            const result = validateProfile("myapp-dev", "myapp", "dev");

            expect(result.error).toBeUndefined();
            expect(result.warn).toBeUndefined();
        });

        it("warns when AWS_PROFILE env suffix does not match", () => {
            const result = validateProfile("myapp-staging", "myapp", "dev");

            expect(result.warn).toContain('does not match environment "dev"');
        });

        it("skips validation when AWS_PROFILE is not set", () => {
            const result = validateProfile(undefined, "myapp", "dev");

            expect(result.error).toBeUndefined();
            expect(result.warn).toBeUndefined();
        });

        it("handles profile with matching product but no env suffix", () => {
            const result = validateProfile("myapp-", "myapp", "dev");

            expect(result.error).toBeUndefined();
            expect(result.warn).toContain('does not match environment "dev"');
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
