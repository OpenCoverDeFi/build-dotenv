import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

import { Env } from '@/env.js';
import { BuildDotenvError } from '@/errors.js';

const { loggerMock } = vi.hoisted(() => ({
    loggerMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/logger.js', () => ({
    logger: loggerMock,
}));

const sendMock = vi.fn();

vi.mock('@aws-sdk/client-ssm', () => ({
    SSMClient: class {
        public send = sendMock;
    },
    GetParametersCommand: class {
        constructor(public input: unknown) {}
    },
}));

// One shared config fixture (real zod) covering every scenario. Each test writes its
// own `.env.<env>.example` and builds the matching env. Fixtures live under the repo so
// the bare `zod` import resolves from the project's node_modules.
const CONFIG = [
    `import { z } from "zod";`,
    `export default {`,
    `    product: "myapp",`,
    `    envs: {`,
    `        foobaz: { schema: z.object({ FOO: z.string(), BAZ: z.string() }) },`,
    `        foo: { schema: z.object({ FOO: z.string() }) },`,
    `        ssmstr: { schema: z.object({ DATABASE_URL: z.string(), PORT: z.string() }) },`,
    `        ssmkeys: { schema: z.object({ DATABASE_URL: z.string(), API_KEY: z.string() }) },`,
    `        missing: { schema: z.object({ FOO: z.string(), BAR: z.string() }) },`,
    `        derived: { schema: z.object({ FOO: z.string(), POSTGRES_UID: z.string() }), derived: { POSTGRES_UID: "1000" } },`,
    `        optional: { schema: z.object({ FOO: z.string(), BAR: z.string().optional() }) },`,
    `        defaulted: { schema: z.object({ FOO: z.string(), BAR: z.string().default("fallback") }) },`,
    `        coerce: { schema: z.object({ PORT: z.coerce.number() }) },`,
    `        shell: { schema: z.object({ POSTGRES_DB: z.string(), POSTGRES_HOST: z.string(), POSTGRES_PWD: z.string(), POSTGRES_URL: z.string(), POSTGRES_USER: z.string() }) },`,
    `        sort: { schema: z.object({ ZEBRA: z.string(), ALPHA: z.string(), MIDDLE: z.string() }) },`,
    `        empty: { schema: z.object({}) },`,
    `        derivedoverride: { schema: z.object({ FOO: z.string() }), derived: { FOO: "overridden" } },`,
    `        productclash: { schema: z.object({ PRODUCT: z.string() }) },`,
    `        equals: { schema: z.object({ CONNECTION: z.string() }) },`,
    `        quotes: { schema: z.object({ MSG: z.string() }) },`,
    `    },`,
    `};`,
].join('\n');

describe('Env.build', () => {
    const originalCwd = process.cwd();
    const originalAwsProfile = process.env['AWS_PROFILE'];
    let dir: string;

    beforeAll(() => {
        dir = mkdtempSync(path.join(originalCwd, 'tmp-env-test-'));
        writeFileSync(path.join(dir, 'env.config.mjs'), CONFIG);
        process.chdir(dir);
    });

    afterAll(() => {
        process.chdir(originalCwd);

        if (originalAwsProfile === undefined) delete process.env['AWS_PROFILE'];
        else process.env['AWS_PROFILE'] = originalAwsProfile;

        rmSync(dir, { recursive: true, force: true });
    });

    beforeEach(() => {
        delete process.env['AWS_PROFILE'];
        vi.clearAllMocks();
    });

    function example(env: string, contents: string): void {
        writeFileSync(path.join(dir, `.env.${env}.example`), contents);
    }

    function dotenv(): string {
        return readFileSync(path.join(dir, '.env'), 'utf8');
    }

    it('writes .env from example file with schema validation', async () => {
        example('foobaz', 'FOO=bar\nBAZ=qux\n');

        await Env.build('foobaz');

        expect(dotenv()).toContain('FOO=bar');
        expect(dotenv()).toContain('BAZ=qux');
    });

    it('resolves SSM refs and writes .env', async () => {
        example('ssmstr', 'DATABASE_URL=ssm:db-url-dev\nPORT=3000\n');
        sendMock.mockResolvedValueOnce({
            Parameters: [{ Name: 'myapp-db-url-dev', Value: 'postgres://localhost/db' }],
            InvalidParameters: [],
        });

        await Env.build('ssmstr');

        expect(dotenv()).toContain('DATABASE_URL=postgres://localhost/db');
        expect(dotenv()).toContain('PORT=3000');
    });

    it('calls SSM with correct parameter names', async () => {
        example('ssmkeys', 'DATABASE_URL=ssm:db-url-dev\nAPI_KEY=ssm:api-key-dev\n');
        sendMock.mockResolvedValueOnce({
            Parameters: [
                { Name: 'myapp-db-url-dev', Value: 'pg://host/db' },
                { Name: 'myapp-api-key-dev', Value: 'secret' },
            ],
            InvalidParameters: [],
        });

        await Env.build('ssmkeys');

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(dotenv()).toContain('DATABASE_URL=pg://host/db');
        expect(dotenv()).toContain('API_KEY=secret');
    });

    it('throws when env is not in config', async () => {
        example('prod', 'FOO=bar\n');

        await expect(Env.build('prod')).rejects.toThrow('Environment "prod" not found in config');
    });

    it('does not fall back to .env.example for named envs', async () => {
        writeFileSync(path.join(dir, '.env.example'), 'FOO=bar\n');

        await expect(Env.build('foo')).rejects.toThrow('Example file not found: .env.foo.example');
    });

    it('throws BuildDotenvError when config has no default export', async () => {
        const badDir = mkdtempSync(path.join(originalCwd, 'tmp-env-bad-config-'));
        writeFileSync(path.join(badDir, 'env.config.mjs'), `export const config = {};`);
        writeFileSync(path.join(badDir, '.env.dev.example'), 'FOO=bar\n');

        try {
            process.chdir(badDir);
            await expect(Env.build('dev')).rejects.toBeInstanceOf(BuildDotenvError);
            await expect(Env.build('dev')).rejects.toThrow('Config file must have a default export');
        } finally {
            process.chdir(dir);
            rmSync(badDir, { recursive: true, force: true });
        }
    });

    it('throws when schema keys missing in file', async () => {
        example('missing', 'FOO=bar\n');

        await expect(Env.build('missing')).rejects.toThrow('Keys missing in .env.missing.example: BAR');
    });

    it('merges user-supplied values into .env', async () => {
        example('derived', 'FOO=bar\n');

        await Env.build('derived');

        expect(dotenv()).toContain('FOO=bar');
        expect(dotenv()).toContain('POSTGRES_UID=1000');
    });

    it('allows missing optional schema keys', async () => {
        example('optional', 'FOO=bar\n');

        await expect(Env.build('optional')).resolves.toBeUndefined();
    });

    it('allows missing defaulted schema keys', async () => {
        example('defaulted', 'FOO=bar\n');

        await expect(Env.build('defaulted')).resolves.toBeUndefined();
    });

    it('throws on Zod validation failure', async () => {
        example('coerce', 'PORT=not-a-number\n');

        await expect(Env.build('coerce')).rejects.toThrow('Validation failed');
    });

    it('does not call SSM when no ssm: prefixes', async () => {
        example('foo', 'FOO=bar\n');

        await Env.build('foo');

        expect(sendMock).not.toHaveBeenCalled();
    });

    it('preserves shell variable references in values', async () => {
        example(
            'shell',
            [
                'POSTGRES_HOST=localhost',
                'POSTGRES_DB=mydb',
                'POSTGRES_USER=user',
                'POSTGRES_PWD=pass',
                'POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}',
            ].join('\n')
        );

        await Env.build('shell');

        expect(dotenv()).toContain(
            'POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}'
        );
    });

    it('sorts output alphabetically', async () => {
        example('sort', 'ZEBRA=z\nALPHA=a\nMIDDLE=m\n');

        await Env.build('sort');

        const keys = dotenv()
            .split('\n')
            .filter((l) => l.includes('='))
            .map((l) => l.split('=')[0]);
        expect(keys).toEqual(['ALPHA', 'MIDDLE', 'PRODUCT', 'ZEBRA']);
    });

    it('writes empty file for no envs', async () => {
        example('empty', '');

        await Env.build('empty');

        expect(dotenv()).toBe('PRODUCT=myapp\n');
    });

    it('includes PRODUCT from config in output', async () => {
        example('foo', 'FOO=bar\n');

        await Env.build('foo');

        expect(dotenv()).toContain('PRODUCT=myapp');
    });

    it('warns when derived value overrides file key', async () => {
        example('derivedoverride', 'FOO=original\n');

        await Env.build('derivedoverride');

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('overrides key "FOO"'));
        expect(dotenv()).toContain('FOO=overridden');
    });

    it('warns when PRODUCT key exists in example file', async () => {
        example('productclash', 'PRODUCT=old\n');

        await Env.build('productclash');

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('overrides key "PRODUCT"'));
        expect(dotenv()).toContain('PRODUCT=myapp');
    });

    it('writes .env with restricted permissions (0o600)', async () => {
        example('foo', 'FOO=bar\n');

        await Env.build('foo');

        const mode = statSync(path.join(dir, '.env')).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it('tightens permissions on an existing .env file', async () => {
        example('foo', 'FOO=bar\n');
        const envPath = path.join(dir, '.env');
        writeFileSync(envPath, 'FOO=old\n', { mode: 0o644 });
        chmodSync(envPath, 0o644);

        await Env.build('foo');

        const mode = statSync(envPath).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it('handles values with equals signs', async () => {
        example('equals', 'CONNECTION=host=localhost;port=5432\n');

        await Env.build('equals');

        expect(dotenv()).toContain('CONNECTION=host=localhost;port=5432');
    });

    it('handles values with quotes', async () => {
        example('quotes', 'MSG="hello world"\n');

        await Env.build('quotes');

        expect(dotenv()).toContain('MSG=hello world');
    });

    it('strips single quotes literally', async () => {
        example('quotes', "MSG='hello world'\n");

        await Env.build('quotes');

        expect(dotenv()).toContain('MSG=hello world');
    });

    it('strips inline comments from unquoted values', async () => {
        example('foo', 'FOO=bar # trailing comment\n');

        await Env.build('foo');

        expect(dotenv()).toContain('FOO=bar\n');
        expect(dotenv()).not.toContain('comment');
    });

    it('keeps a comment inside quotes', async () => {
        example('quotes', 'MSG="bar # not a comment"\n');

        await Env.build('quotes');

        expect(dotenv()).toContain('MSG=bar # not a comment');
    });

    it('allows comments after quoted values', async () => {
        example('quotes', 'MSG="hello world" # trailing comment\n');

        await Env.build('quotes');

        expect(dotenv()).toContain('MSG=hello world');
    });

    it('throws when a parsed value is multiline', async () => {
        example('quotes', 'MSG="line1\\nline2"\n');

        await expect(Env.build('quotes')).rejects.toThrow(
            'Invalid env value for "MSG": multiline values are not supported'
        );
    });

    it('writes surrounding whitespace without re-quoting', async () => {
        example('quotes', 'MSG="  spaced  "\n');

        await Env.build('quotes');

        expect(dotenv()).toContain('MSG=  spaced  ');
    });

    it('throws when an env line has an empty key', async () => {
        example('foo', '=bar\n');

        await expect(Env.build('foo')).rejects.toThrow('Invalid env key in .env.foo.example:1');
    });

    it('throws when an env key is duplicated', async () => {
        example('foo', 'FOO=one\nFOO=two\n');

        await expect(Env.build('foo')).rejects.toThrow('Duplicate env key "FOO" in .env.foo.example:2');
    });

    it('throws when a quoted value has unexpected trailing text', async () => {
        example('quotes', 'MSG="hello"junk\n');

        await expect(Env.build('quotes')).rejects.toThrow('Invalid quoted env value in .env.quotes.example:1');
    });

    it('throws when an env line is missing a separator', async () => {
        example('foo', 'FOO\n');

        await expect(Env.build('foo')).rejects.toThrow('Invalid env line in .env.foo.example:1');
    });
});

describe('Env.build single-env config', () => {
    const originalCwd = process.cwd();
    const originalAwsProfile = process.env['AWS_PROFILE'];
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(path.join(originalCwd, 'tmp-single-env-test-'));
        process.chdir(dir);
        delete process.env['AWS_PROFILE'];
        vi.clearAllMocks();
    });

    afterEach(() => {
        process.chdir(originalCwd);

        if (originalAwsProfile === undefined) delete process.env['AWS_PROFILE'];
        else process.env['AWS_PROFILE'] = originalAwsProfile;

        rmSync(dir, { recursive: true, force: true });
    });

    function writeSingleConfig(extra = ''): void {
        writeFileSync(
            path.join(dir, 'env.config.mjs'),
            [
                `import { z } from "zod";`,
                `export default {`,
                `    product: "myapp",`,
                `    schema: z.object({ FOO: z.string(), POSTGRES_UID: z.string().optional() }),`,
                extra,
                `};`,
            ]
                .filter(Boolean)
                .join('\n')
        );
    }

    function dotenv(): string {
        return readFileSync(path.join(dir, '.env'), 'utf8');
    }

    it('writes .env from .env.example', async () => {
        writeSingleConfig();
        writeFileSync(path.join(dir, '.env.example'), 'FOO=bar\n');

        await Env.build();

        expect(dotenv()).toContain('FOO=bar');
        expect(dotenv()).toContain('PRODUCT=myapp');
    });

    it('merges top-level derived values', async () => {
        writeSingleConfig(`    derived: { POSTGRES_UID: "1000" },`);
        writeFileSync(path.join(dir, '.env.example'), 'FOO=bar\n');

        await Env.build();

        expect(dotenv()).toContain('POSTGRES_UID=1000');
    });

    it('resolves SSM refs with product prefix', async () => {
        writeSingleConfig();
        writeFileSync(path.join(dir, '.env.example'), 'FOO=ssm:foo\n');
        sendMock.mockResolvedValueOnce({
            Parameters: [{ Name: 'myapp-foo', Value: 'secret' }],
            InvalidParameters: [],
        });

        await Env.build();

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(dotenv()).toContain('FOO=secret');
    });

    it('warns and ignores env arguments', async () => {
        writeSingleConfig();
        writeFileSync(path.join(dir, '.env.example'), 'FOO=bar\n');

        await Env.build('prod');

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('does not define named environments'));
        expect(dotenv()).toContain('FOO=bar');
    });
});
