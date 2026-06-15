import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'dotenv';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

import { buildDotenv, writeEnv } from '@/env.js';
import { BuildDotenvError } from '@/errors.js';
import { type VarsBySource } from '@/types.js';

const configEntry = path.join(process.cwd(), 'src/config.ts');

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

// One config fixture (real zod) covering every scenario. Fixtures live under the repo so
// the bare `zod` import resolves from the project's node_modules.
const CONFIG = [
    `import { z } from "zod";`,
    `import { defineConfig } from ${JSON.stringify(pathToFileURL(configEntry).href)};`,
    `export default defineConfig({`,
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
    `});`,
].join('\n');

const DEFAULT_TEMPLATES: Record<string, string> = {
    coerce: 'PORT=3000\n',
    defaulted: 'FOO=bar\n',
    derived: 'FOO=bar\n',
    derivedoverride: 'FOO=original\n',
    empty: '',
    equals: 'CONNECTION=host=localhost;port=5432\n',
    foo: 'FOO=bar\n',
    foobaz: 'FOO=bar\nBAZ=qux\n',
    missing: 'FOO=bar\nBAR=baz\n',
    optional: 'FOO=bar\n',
    productclash: 'PRODUCT=old\n',
    quotes: 'MSG=hello world\n',
    shell: [
        'POSTGRES_HOST=localhost',
        'POSTGRES_DB=mydb',
        'POSTGRES_USER=user',
        'POSTGRES_PWD=pass',
        'POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}',
    ].join('\n'),
    sort: 'ZEBRA=z\nALPHA=a\nMIDDLE=m\n',
    ssmkeys: 'DATABASE_URL=pg://host/db\nAPI_KEY=plain\n',
    ssmstr: 'DATABASE_URL=postgres://localhost/db\nPORT=3000\n',
};

function dotenv(): string {
    return readFileSync(path.join(process.cwd(), '.env'), 'utf8');
}

describe('buildDotenv', () => {
    const originalCwd = process.cwd();
    let dir: string;

    beforeAll(() => {
        dir = mkdtempSync(path.join(originalCwd, 'tmp-env-test-'));
        for (const [env, contents] of Object.entries(DEFAULT_TEMPLATES)) {
            writeFileSync(path.join(dir, `.env.${env}.example`), contents);
        }
        writeFileSync(path.join(dir, 'env.config.mjs'), CONFIG);
        process.chdir(dir);
    });

    afterAll(() => {
        process.chdir(originalCwd);

        rmSync(dir, { recursive: true, force: true });
    });

    beforeEach(() => {
        process.chdir(dir);
        delete process.env['AWS_PROFILE'];
        vi.clearAllMocks();
    });

    function schema(env: string, contents: string): void {
        const caseDir = mkdtempSync(path.join(dir, `case-${env}-`));

        for (const [defaultEnv, defaultContents] of Object.entries(DEFAULT_TEMPLATES)) {
            writeFileSync(path.join(caseDir, `.env.${defaultEnv}.example`), defaultContents);
        }

        writeFileSync(path.join(caseDir, `.env.${env}.example`), contents);
        writeFileSync(path.join(caseDir, 'env.config.mjs'), CONFIG);
        process.chdir(caseDir);
    }

    it('writes .env from env template with schema validation', async () => {
        schema('foobaz', 'FOO=bar\nBAZ=qux\n');

        await buildDotenv('foobaz');

        expect(dotenv()).toContain('FOO=bar');
        expect(dotenv()).toContain('BAZ=qux');
    });

    it('resolves SSM refs and writes .env', async () => {
        schema('ssmstr', 'DATABASE_URL=ssm:db-url-dev\nPORT=3000\n');
        sendMock.mockResolvedValueOnce({
            Parameters: [{ Name: 'myapp-db-url-dev', Value: 'postgres://localhost/db' }],
            InvalidParameters: [],
        });

        await buildDotenv('ssmstr');

        expect(dotenv()).toContain('DATABASE_URL=postgres://localhost/db');
        expect(dotenv()).toContain('PORT=3000');
    });

    it('calls SSM with correct parameter names', async () => {
        schema('ssmkeys', 'DATABASE_URL=ssm:db-url-dev\nAPI_KEY=ssm:api-key-dev\n');
        sendMock.mockResolvedValueOnce({
            Parameters: [
                { Name: 'myapp-db-url-dev', Value: 'pg://host/db' },
                { Name: 'myapp-api-key-dev', Value: 'secret' },
            ],
            InvalidParameters: [],
        });

        await buildDotenv('ssmkeys');

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(dotenv()).toContain('DATABASE_URL=pg://host/db');
        expect(dotenv()).toContain('API_KEY=secret');
    });

    it('throws when env is not in config', async () => {
        schema('prod', 'FOO=bar\n');

        await expect(buildDotenv('prod')).rejects.toThrow('Environment "prod" not found in config');
    });

    it('does not fall back to .env.example for named envs', async () => {
        const originalCwd = process.cwd();
        const badDir = mkdtempSync(path.join(originalCwd, 'tmp-env-missing-template-'));

        writeFileSync(
            path.join(badDir, 'env.config.mjs'),
            [
                `import { z } from "zod";`,
                `import { defineConfig } from ${JSON.stringify(pathToFileURL(configEntry).href)};`,
                `export default defineConfig({`,
                `    product: "myapp",`,
                `    envs: { foo: { schema: z.object({ FOO: z.string() }) } },`,
                `});`,
            ].join('\n')
        );
        writeFileSync(path.join(badDir, '.env.example'), 'FOO=bar\n');

        try {
            process.chdir(badDir);
            await expect(buildDotenv('foo')).rejects.toThrow('Env template file not found: .env.foo.example');
        } finally {
            process.chdir(originalCwd);
            rmSync(badDir, { recursive: true, force: true });
        }
    });

    it('throws BuildDotenvError when config has no default export', async () => {
        const badDir = mkdtempSync(path.join(originalCwd, 'tmp-env-bad-config-'));
        writeFileSync(path.join(badDir, 'env.config.mjs'), `export const config = {};`);
        writeFileSync(path.join(badDir, '.env.dev.example'), 'FOO=bar\n');

        try {
            process.chdir(badDir);
            await expect(buildDotenv('dev')).rejects.toBeInstanceOf(BuildDotenvError);
            await expect(buildDotenv('dev')).rejects.toThrow('Config file must have a default export');
        } finally {
            process.chdir(dir);
            rmSync(badDir, { recursive: true, force: true });
        }
    });

    it('throws when schema keys missing in file', async () => {
        schema('missing', 'FOO=bar\n');

        await expect(buildDotenv('missing')).rejects.toThrow('Validation failed for missing');
    });

    it('merges user-supplied values into .env', async () => {
        schema('derived', 'FOO=bar\n');

        await buildDotenv('derived');

        expect(dotenv()).toContain('FOO=bar');
        expect(dotenv()).toContain('POSTGRES_UID=1000');
    });

    it('writes derived variables last so they can reference earlier ones', async () => {
        schema('derived', 'FOO=bar\n');

        await buildDotenv('derived');

        const keys = dotenv()
            .split('\n')
            .filter((l) => l.includes('='))
            .map((l) => l.split('=')[0]);
        // FOO (file) and PRODUCT (injected) are sorted; the derived POSTGRES_UID trails them.
        expect(keys).toEqual(['FOO', 'PRODUCT', 'POSTGRES_UID']);
    });

    it('allows missing optional schema keys', async () => {
        schema('optional', 'FOO=bar\n');

        await expect(buildDotenv('optional')).resolves.toBeUndefined();
    });

    it('allows missing defaulted schema keys', async () => {
        schema('defaulted', 'FOO=bar\n');

        await expect(buildDotenv('defaulted')).resolves.toBeUndefined();
    });

    it('throws on Zod validation failure', async () => {
        schema('coerce', 'PORT=not-a-number\n');

        await expect(buildDotenv('coerce')).rejects.toThrow('Validation failed');
    });

    it('does not call SSM when no ssm: prefixes', async () => {
        schema('foo', 'FOO=bar\n');

        await buildDotenv('foo');

        expect(sendMock).not.toHaveBeenCalled();
    });

    it('preserves shell variable references in values', async () => {
        schema(
            'shell',
            [
                'POSTGRES_HOST=localhost',
                'POSTGRES_DB=mydb',
                'POSTGRES_USER=user',
                'POSTGRES_PWD=pass',
                'POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}',
            ].join('\n')
        );

        await buildDotenv('shell');

        expect(dotenv()).toContain(
            'POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}'
        );
    });

    it('sorts output alphabetically', async () => {
        schema('sort', 'ZEBRA=z\nALPHA=a\nMIDDLE=m\n');

        await buildDotenv('sort');

        const keys = dotenv()
            .split('\n')
            .filter((l) => l.includes('='))
            .map((l) => l.split('=')[0]);
        expect(keys).toEqual(['ALPHA', 'MIDDLE', 'PRODUCT', 'ZEBRA']);
    });

    it('writes empty file for no envs', async () => {
        schema('empty', '');

        await buildDotenv('empty');

        expect(dotenv()).toBe('PRODUCT=myapp\n');
    });

    it('includes PRODUCT from config in output', async () => {
        schema('foo', 'FOO=bar\n');

        await buildDotenv('foo');

        expect(dotenv()).toContain('PRODUCT=myapp');
    });

    it('warns when derived value overrides file key', async () => {
        schema('derivedoverride', 'FOO=original\n');

        await buildDotenv('derivedoverride');

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('overrides key "FOO"'));
        expect(dotenv()).toContain('FOO=overridden');
    });

    it('warns when PRODUCT key exists in env template', async () => {
        schema('productclash', 'PRODUCT=old\n');

        await buildDotenv('productclash');

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('overrides key "PRODUCT"'));
        expect(dotenv()).toContain('PRODUCT=myapp');
    });

    it('writes .env with restricted permissions (0o600)', async () => {
        schema('foo', 'FOO=bar\n');

        await buildDotenv('foo');

        const mode = statSync(path.join(process.cwd(), '.env')).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it('tightens permissions on an existing .env file', async () => {
        schema('foo', 'FOO=bar\n');
        const envPath = path.join(process.cwd(), '.env');
        writeFileSync(envPath, 'FOO=old\n', { mode: 0o644 });
        chmodSync(envPath, 0o644);

        await buildDotenv('foo');

        const mode = statSync(envPath).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it('handles values with equals signs', async () => {
        schema('equals', 'CONNECTION=host=localhost;port=5432\n');

        await buildDotenv('equals');

        expect(dotenv()).toContain('CONNECTION=host=localhost;port=5432');
    });

    it('handles values with quotes', async () => {
        schema('quotes', 'MSG="hello world"\n');

        await buildDotenv('quotes');

        expect(dotenv()).toContain('MSG=hello world');
    });

    it('strips single quotes literally', async () => {
        schema('quotes', "MSG='hello world'\n");

        await buildDotenv('quotes');

        expect(dotenv()).toContain('MSG=hello world');
    });

    it('strips inline comments from unquoted values', async () => {
        schema('foo', 'FOO=bar # trailing comment\n');

        await buildDotenv('foo');

        expect(dotenv()).toContain('FOO=bar\n');
        expect(dotenv()).not.toContain('comment');
    });

    it('keeps a comment inside quotes', async () => {
        schema('quotes', 'MSG="bar # not a comment"\n');

        await buildDotenv('quotes');

        // The `#` must be quoted on output, otherwise re-parsing would strip it as a comment.
        expect(parse(dotenv())['MSG']).toBe('bar # not a comment');
    });

    it('allows comments after quoted values', async () => {
        schema('quotes', 'MSG="hello world" # trailing comment\n');

        await buildDotenv('quotes');

        expect(dotenv()).toContain('MSG=hello world');
    });

    it('throws when a parsed value is multiline', async () => {
        schema('quotes', 'MSG="line1\\nline2"\n');

        await expect(buildDotenv('quotes')).rejects.toThrow(
            'Invalid env value for "MSG": multiline values are not supported'
        );
    });

    it('quotes surrounding whitespace so it survives a round-trip', async () => {
        schema('quotes', 'MSG="  spaced  "\n');

        await buildDotenv('quotes');

        // Unquoted, dotenv would trim the padding; quoting preserves it exactly.
        expect(dotenv()).toContain("MSG='  spaced  '");
        expect(parse(dotenv())['MSG']).toBe('  spaced  ');
    });

    it('throws through schema validation when an env line is missing a separator', async () => {
        schema('foo', 'FOO\n');

        await expect(buildDotenv('foo')).rejects.toThrow('Validation failed for foo');
    });
});

describe('buildDotenv single-env config', () => {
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
                `import { defineConfig } from ${JSON.stringify(pathToFileURL(configEntry).href)};`,
                `export default defineConfig({`,
                `    product: "myapp",`,
                `    schema: z.object({ FOO: z.string(), POSTGRES_UID: z.string().optional() }),`,
                extra,
                `});`,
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

        await buildDotenv();

        expect(dotenv()).toContain('FOO=bar');
        expect(dotenv()).toContain('PRODUCT=myapp');
    });

    it('merges top-level derived values', async () => {
        writeSingleConfig(`    derived: { POSTGRES_UID: "1000" },`);
        writeFileSync(path.join(dir, '.env.example'), 'FOO=bar\n');

        await buildDotenv();

        expect(dotenv()).toContain('POSTGRES_UID=1000');
    });

    it('resolves SSM refs with product prefix', async () => {
        writeSingleConfig();
        writeFileSync(path.join(dir, '.env.example'), 'FOO=ssm:foo\n');
        sendMock.mockResolvedValueOnce({
            Parameters: [{ Name: 'myapp-foo', Value: 'secret' }],
            InvalidParameters: [],
        });

        await buildDotenv();

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(dotenv()).toContain('FOO=secret');
    });

    it('warns and ignores env arguments', async () => {
        writeSingleConfig();
        writeFileSync(path.join(dir, '.env.example'), 'FOO=bar\n');

        await buildDotenv('prod');

        expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('does not define named environments'));
        expect(dotenv()).toContain('FOO=bar');
    });
});

function asVars(record: Record<string, string>): VarsBySource {
    return { envs: Object.entries(record), ssm: [], derived: [], product: [] };
}

describe('writeEnv round-trip', () => {
    const originalCwd = process.cwd();
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(path.join(originalCwd, 'tmp-roundtrip-'));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    async function roundTrip(record: Record<string, string>): Promise<Record<string, string>> {
        await writeEnv(dir, asVars(record));

        return parse(readFileSync(path.join(dir, '.env'), 'utf8'));
    }

    // Every value here must come back out of dotenv.parse byte-for-byte identical.
    const VALUES: ReadonlyArray<readonly [name: string, value: string]> = [
        ['plain', 'simpleValue123'],
        ['empty', ''],
        ['internal spaces', 'hello world'],
        ['leading/trailing spaces', '  padded  '],
        ['only spaces', '   '],
        ['tab', 'a\tb'],
        ['hash mid', 'value # not a comment'],
        ['hash leading', '#starts-with-hash'],
        ['hash no space', 'a#b'],
        ['exclamation', '!bang!'],
        ['dollar and braces', 'postgres://${USER}:${PWD}@host/db'],
        ['shell specials', '!@#$%^&*()_+-={}[]|;:,.<>?/~'],
        ['equals', 'host=localhost;port=5432'],
        ['url', 'postgres://user:pass@localhost:5432/db'],
        ['single quote', "it's a value"],
        ['double quote', 'say "hello"'],
        ['single and double', `mix 'a' and "b"`],
        ['backtick', 'a `tick` b'],
        ['single quote and double quote at edges', `'wrapped'`],
        ['double-quote wrapped', '"wrapped"'],
        ['backslash', String.raw`a\b`],
        ['literal backslash-n (not a newline)', String.raw`a\nb`],
        ['literal backslash-t', String.raw`a\tb`],
        ['trailing backslash', 'ends\\'],
        ['kitchen sink', String.raw`  a='b' "c" #d $e \f !g;h=i  `],
    ];

    it.each(VALUES)('round-trips value: %s', async (_name, value) => {
        const result = await roundTrip({ KEY: value });

        expect(result['KEY']).toBe(value);
    });

    it('round-trips many keys at once regardless of sort order', async () => {
        const record = {
            ZEBRA: 'last alphabetically',
            ALPHA: "first with 'quotes'",
            MIDDLE: 'has = and # and spaces',
            EMPTY: '',
        };

        expect(await roundTrip(record)).toEqual(record);
    });

    it('throws on values containing both a single quote and a backtick', async () => {
        await expect(writeEnv(dir, asVars({ KEY: "can't use `either`" }))).rejects.toThrow(BuildDotenvError);
        await expect(writeEnv(dir, asVars({ KEY: "can't use `either`" }))).rejects.toThrow(
            'both a single quote and a backtick'
        );
    });

    it('still rejects multiline values', async () => {
        await expect(writeEnv(dir, asVars({ KEY: 'line1\nline2' }))).rejects.toThrow(
            'multiline values are not supported'
        );
    });

    it('writes derived vars last, in declaration order, after the sorted plain vars', async () => {
        await writeEnv(dir, {
            envs: Object.entries({ ZEBRA: 'z', ALPHA: 'a' }),
            ssm: [],
            derived: Object.entries({ D_SECOND: '${ALPHA}-2', D_FIRST: '1' }),
            product: Object.entries({ PRODUCT: 'myapp' }),
        });

        const keys = readFileSync(path.join(dir, '.env'), 'utf8')
            .split('\n')
            .filter((l) => l.includes('='))
            .map((l) => l.split('=')[0]);
        // Plain vars (ALPHA, PRODUCT, ZEBRA) are sorted; derived vars trail them in
        // declaration order (D_SECOND before D_FIRST), not alphabetically.
        expect(keys).toEqual(['ALPHA', 'PRODUCT', 'ZEBRA', 'D_SECOND', 'D_FIRST']);
    });
});
