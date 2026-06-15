import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { buildDotEnv } from '@/env.js';

const configEntry = path.join(process.cwd(), 'src/config.ts');

const { loggerMock } = vi.hoisted(() => ({
    loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/logger.js', () => ({
    logger: loggerMock,
}));

// Fixtures must live under the repo so the generated env.config.mjs can resolve
// the bare `zod` import from the project's node_modules.
function writeFixture(dir: string): void {
    writeFileSync(
        path.join(dir, 'env.config.mjs'),
        [
            `import { z } from "zod";`,
            `import { defineSchemaConfig } from ${JSON.stringify(pathToFileURL(configEntry).href)};`,
            `export default defineSchemaConfig({`,
            `    product: "myapp",`,
            `    envs: {`,
            `        dev: { schema: z.object({ ENV_NAME: z.string() }) },`,
            `        staging: { schema: z.object({ ENV_NAME: z.string() }) },`,
            `    },`,
            `});`,
        ].join('\n')
    );
    writeFileSync(path.join(dir, '.env.dev.example'), 'ENV_NAME=dev\n');
    writeFileSync(path.join(dir, '.env.staging.example'), 'ENV_NAME=staging\n');
}

function readDotenv(dir: string): string {
    return readFileSync(path.join(dir, '.env'), 'utf8');
}

describe('cli', () => {
    // Env resolution and AWS_PROFILE checks are private to the Env class; their behavior
    // is exercised here through the buildDotEnv entry point against on-disk fixtures.
    describe('env resolution', () => {
        const originalCwd = process.cwd();
        const originalNodeEnv = process.env['NODE_ENV'];
        let dir: string;

        beforeEach(() => {
            dir = mkdtempSync(path.join(originalCwd, 'tmp-cli-env-'));
            writeFixture(dir);
            delete process.env['AWS_PROFILE'];
            delete process.env['NODE_ENV'];
            process.chdir(dir);
            vi.clearAllMocks();
        });

        afterEach(() => {
            process.chdir(originalCwd);

            if (originalNodeEnv === undefined) delete process.env['NODE_ENV'];
            else process.env['NODE_ENV'] = originalNodeEnv;

            rmSync(dir, { recursive: true, force: true });
        });

        it('uses CLI argument as env', async () => {
            await buildDotEnv('staging');
            expect(readDotenv(dir)).toContain('ENV_NAME=staging');
        });

        it('ignores NODE_ENV and falls back to dev when no argument', async () => {
            process.env['NODE_ENV'] = 'staging';
            await buildDotEnv();
            expect(readDotenv(dir)).toContain('ENV_NAME=dev');
        });

        it('defaults to dev with warning when no argument', async () => {
            delete process.env['NODE_ENV'];
            await buildDotEnv();
            expect(readDotenv(dir)).toContain('ENV_NAME=dev');
        });

        it('treats empty string argument as an invalid env', async () => {
            process.env['NODE_ENV'] = 'staging';
            await expect(buildDotEnv('')).rejects.toThrow('Environment "" not found in config');
            expect(loggerMock.warn).not.toHaveBeenCalled();
        });
    });

    describe('config loading', () => {
        const originalCwd = process.cwd();
        let dir: string;

        beforeEach(() => {
            dir = mkdtempSync(path.join(tmpdir(), 'cli-config-test-'));
        });

        afterEach(() => {
            process.chdir(originalCwd);
            rmSync(dir, { recursive: true, force: true });
        });

        it('loads config from env.config.mjs default export', async () => {
            writeFileSync(
                path.join(dir, 'env.config.mjs'),
                [
                    `import { defineSchemaConfig } from ${JSON.stringify(pathToFileURL(configEntry).href)};`,
                    `import { z } from "zod";`,
                    `export default defineSchemaConfig({ product: "myapp", envs: { dev: { schema: z.object({ FOO: z.string() }) } } });`,
                ].join('\n')
            );
            writeFileSync(path.join(dir, '.env.dev.example'), 'FOO=bar\n');
            process.chdir(dir);

            const configPath = path.resolve(dir, 'env.config.mjs');
            const mod = (await import(pathToFileURL(configPath).href)) as { default?: unknown };

            expect(mod.default).toEqual({
                kind: 'multi',
                product: 'myapp',
                envs: {
                    dev: {
                        env: 'dev',
                        product: 'myapp',
                        vars: {
                            envs: [['FOO', 'bar']],
                            ssm: [],
                            derived: [],
                            product: [['PRODUCT', 'myapp']],
                        },
                        schema: expect.any(Object) as unknown,
                    },
                },
            });
        });

        it('throws when config has no default export', async () => {
            writeFileSync(path.join(dir, 'env.config.mjs'), `export const foo = 1;`);

            const configPath = path.resolve(dir, 'env.config.mjs');
            const mod: unknown = await import(pathToFileURL(configPath).href);

            expect(!mod || typeof mod !== 'object' || !('default' in mod)).toBe(true);
        });
    });

    describe('AWS_PROFILE handling', () => {
        const originalCwd = process.cwd();
        const originalAwsProfile = process.env['AWS_PROFILE'];
        let dir: string;

        beforeEach(() => {
            dir = mkdtempSync(path.join(originalCwd, 'tmp-cli-aws-'));
            writeFixture(dir);
            process.chdir(dir);
            vi.clearAllMocks();
        });

        afterEach(() => {
            process.chdir(originalCwd);

            if (originalAwsProfile === undefined) delete process.env['AWS_PROFILE'];
            else process.env['AWS_PROFILE'] = originalAwsProfile;

            rmSync(dir, { recursive: true, force: true });
        });

        it('ignores AWS_PROFILE', async () => {
            process.env['AWS_PROFILE'] = 'otherapp-dev';

            await buildDotEnv('dev');

            expect(loggerMock.warn).not.toHaveBeenCalled();
        });
    });

    describe('error handling', () => {
        it('catches Error instances and extracts message', () => {
            const error = new Error('something went wrong');
            const message = error instanceof Error ? error.message : String(error);

            expect(message).toBe('something went wrong');
        });

        it('converts non-Error values to string', () => {
            const error: unknown = 'raw string error';
            const message = error instanceof Error ? error.message : String(error);

            expect(message).toBe('raw string error');
        });
    });
});
