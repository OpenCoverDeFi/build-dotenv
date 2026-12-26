import { rmSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineConfig, pnpmAuth, type Variables } from '@/index.js';

import { createProject, runCli } from './fixtures.js';

const schema = z.object({});
const noVariables = (): Variables => ({});

describe('defineConfig', () => {
    it.each([
        { product: 'tx', schema },
        { product: 'tx', schema, derived: noVariables },
        { product: 'tx', environments: { dev: { schema }, prod: { schema, derived: noVariables } } },
    ])('returns a valid config unchanged', (config) => {
        expect(defineConfig(config)).toBe(config);
    });

    it('takes an async derived', () => {
        const config = { product: 'tx', schema, derived: (): Promise<Variables> => Promise.resolve({}) };

        expect(defineConfig(config)).toBe(config);
    });

    it.each([
        ['a product that is not lowercase alphanumeric', { product: 'TX-1', schema }, 'at product'],
        ['a schema that is not a Zod object', { product: 'tx', schema: z.string() }, 'at schema'],
        ['a derived that is not a function', { product: 'tx', schema, derived: { A: '1' } }, 'at derived'],
        ['a misspelled key', { product: 'tx', schema, derive: noVariables }, '"derive"'],
        ['no environments', { product: 'tx', environments: {} }, 'at environments'],
        ['an environment without a schema', { product: 'tx', environments: { dev: {} } }, 'at environments.dev.schema'],
        [
            'one environment mixed with several',
            { product: 'tx', schema, environments: { dev: { schema } } },
            '"schema"',
        ],
    ])('refuses %s', (_, config, reason) => {
        // @ts-expect-error -- env.config.mjs is JavaScript, so nothing stops these before defineConfig does.
        expect(() => defineConfig(config)).toThrow(reason);
    });
});

describe('pnpmAuth', () => {
    it.each([
        ['missing scope', {}, 'at scope'],
        ['a scope without @', { scope: 'acme' }, 'at scope'],
        ['an invalid registry URL', { scope: '@acme', registry: 'not-a-url' }, 'at registry'],
        ['an invalid token variable name', { scope: '@acme', tokenVar: 'BAD-VAR' }, 'at tokenVar'],
        ['an unknown option', { scope: '@acme', extra: true }, '"extra"'],
    ])('refuses %s', (_, options, reason) => {
        // @ts-expect-error -- env.config.mjs is JavaScript, so nothing stops invalid options before pnpmAuth does.
        expect(() => pnpmAuth(options)).toThrow(reason);
    });
});

describe('env.config.mjs', () => {
    it('is named when it is missing', async () => {
        const dir = createProject('', {});

        rmSync(path.join(dir, 'env.config.mjs'));

        await expect(runCli(dir)).resolves.toMatchObject({
            exitCode: 1,
            stderr: `Config not found: ${path.join(dir, 'env.config.mjs')}`,
        });
    });

    it.each([
        ['has no default export', 'export const config = 1;', 'must have a default export'],
        ['exports an invalid config', `export default { product: 'TX' };`, 'at product'],
    ])('is refused when it %s', async (_, text, reason) => {
        const dir = createProject('', { 'env.config.mjs': text });
        const { exitCode, stderr } = await runCli(dir);

        expect(exitCode).toBe(1);
        expect(stderr).toContain(reason);
    });
});
