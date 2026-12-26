import { execFileSync } from 'node:child_process';
import {
    chmodSync,
    linkSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { SSMClient } from '@aws-sdk/client-ssm';
import { parse } from 'dotenv';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createProject, fakeSsm, readDotenv, runCli } from './fixtures.js';

vi.mock('node:fs/promises', { spy: true });

const anySchema = `{ product: 'tx', schema: z.object({}) }`;

describe('choosing the environment', () => {
    const config = `{
        product: 'tx',
        environments: { dev: { schema: z.object({}) }, staging: { schema: z.object({}) } },
    }`;

    it('builds one environment from .env.example and says so', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n' });

        await expect(runCli(dir)).resolves.toEqual({
            exitCode: 0,
            stdout: '.env created from .env.example',
            stderr: '',
        });
        expect(readDotenv(dir)).toBe(`A='1'\nPRODUCT='tx'\n`);
    });

    it('ignores a name when the config has one environment', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n' });

        await expect(runCli(dir, 'prod')).resolves.toMatchObject({ stdout: '.env created from .env.example' });
    });

    it('reads only the template of the named environment', async () => {
        const dir = createProject(config, { '.env.staging.example': 'ENV=staging\n' });

        await expect(runCli(dir, 'staging')).resolves.toMatchObject({
            exitCode: 0,
            stdout: '.env created from .env.staging.example',
        });
        expect(readDotenv(dir)).toBe(`ENV='staging'\nPRODUCT='tx'\n`);
    });

    it('builds dev when several environments are named and none is asked for', async () => {
        const dir = createProject(config, { '.env.dev.example': 'ENV=dev\n' });

        await expect(runCli(dir)).resolves.toMatchObject({ stdout: '.env created from .env.dev.example' });
    });

    it.each(['prod', '', 'constructor'])('refuses the unknown environment "%s"', async (name) => {
        const dir = createProject(config, {});

        await expect(runCli(dir, name)).resolves.toEqual({
            exitCode: 1,
            stdout: '',
            stderr: `Environment "${name}" is not in the config. Available: dev, staging`,
        });
    });

    it('names a missing template', async () => {
        const dir = createProject(config, {});

        await expect(runCli(dir, 'dev')).resolves.toMatchObject({
            exitCode: 1,
            stderr: `Template not found: ${path.join(dir, '.env.dev.example')}`,
        });
    });
});

describe('fetching secrets', () => {
    it('asks for each parameter once, ten at a time', async () => {
        const names = Array.from({ length: 12 }, (_, index) => `secret-${String(index)}`);
        const requests = fakeSsm(Object.fromEntries(names.map((name) => [`tx-${name}`, `value of ${name}`])));
        const lines = names.map((name, index) => `S${String(index)}=ssm:${name}\n`);
        const dir = createProject(anySchema, { '.env.example': `${lines.join('')}AGAIN=ssm:secret-0\n` });

        await runCli(dir);

        expect(requests.map((request) => request.length)).toEqual([10, 2]);
        expect(parse(readDotenv(dir))).toMatchObject({
            S0: 'value of secret-0',
            S11: 'value of secret-11',
            AGAIN: 'value of secret-0',
        });
    });

    it.each(['bad name', 'path/name', ''])('refuses "ssm:%s", which is not an SSM parameter name', async (name) => {
        const requests = fakeSsm({});
        const dir = createProject(anySchema, { '.env.example': `A=ssm:${name}\n` });

        await expect(runCli(dir)).resolves.toMatchObject({
            exitCode: 1,
            stderr: `A: "ssm:${name}" is not an SSM parameter name: use letters, digits, _, . and -`,
        });
        expect(requests).toEqual([]);
    });

    it('lists every variable whose parameter is missing', async () => {
        fakeSsm({ 'tx-found': 'hidden' });

        const dir = createProject(anySchema, { '.env.example': 'A=ssm:found\nB=ssm:lost\nC=ssm:gone\n' });

        await expect(runCli(dir)).resolves.toMatchObject({
            exitCode: 1,
            stderr: 'SSM parameters not found: B (tx-lost), C (tx-gone)',
        });
    });

    it('tries an SSM that never answers three times, then stops and keeps the old file', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=ssm:a\n', '.env': 'old' });
        let requests = 0;
        // Counts every request and never answers.
        const silentSsm = createServer(() => {
            requests += 1;
        });

        await once(silentSsm.listen(0, '127.0.0.1'), 'listening');
        onTestFinished(() => {
            silentSsm.closeAllConnections();
            silentSsm.close();
        });

        vi.spyOn(SSMClient.prototype, 'send').mockRestore();
        vi.stubEnv('AWS_CONFIG_FILE', path.join(dir, 'no-config'));
        vi.stubEnv('AWS_PROFILE', undefined); // A profile would make the SDK skip the credentials below.
        vi.stubEnv('AWS_IGNORE_CONFIGURED_ENDPOINT_URLS', undefined);
        vi.stubEnv('AWS_ENDPOINT_URL_SSM', `http://127.0.0.1:${String((silentSsm.address() as AddressInfo).port)}`);
        vi.stubEnv('AWS_REGION', 'eu-west-1');
        vi.stubEnv('AWS_ACCESS_KEY_ID', 'fake');
        vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'fake');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        onTestFinished(() => {
            vi.useRealTimers();
        });

        const run = runCli(dir);

        for (const attempt of [1, 2, 3]) {
            await vi.waitFor(
                () => {
                    expect(requests).toBe(attempt);
                },
                { timeout: 30_000 } // In real time, for a busy machine.
            );
            await vi.advanceTimersByTimeAsync(10_000);
        }

        await expect(run).resolves.toEqual({
            exitCode: 1,
            stdout: '',
            stderr: 'Could not fetch the SSM parameters: @smithy/node-http-handler - [ERROR] a request has exceeded the configured 10000 ms requestTimeout.',
        });
        expect(readDotenv(dir)).toBe('old');
    });
});

describe('the variables', () => {
    it('skips comments, blank lines and a comment after a value', async () => {
        const dir = createProject(anySchema, {
            '.env.example': '# A-B=1\n\n  # Note: C D=2\nexport A=1 # E-F=3\n\nB: 2\n',
        });

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 0 });
        expect(readDotenv(dir)).toBe(`A='1'\nB='2'\nPRODUCT='tx'\n`);
    });

    it('keeps the order of the template, then adds PRODUCT and the derived variables', async () => {
        fakeSsm({ 'tx-db-user': 'user' });

        const dir = createProject(
            `{
                product: 'tx',
                schema: z.object({ POSTGRES_USER: z.literal('user'), PRODUCT: z.literal('tx'), A: z.literal('user') }),
                derived: ({ PRODUCT, POSTGRES_USER }) => ({ B: PRODUCT, A: POSTGRES_USER }),
            }`,

            { '.env.example': 'POSTGRES_USER=ssm:db-user\nPOSTGRES_URL="postgres://${POSTGRES_USER}@db"\n' }
        );

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 0 });

        expect(readDotenv(dir)).toBe(
            [
                `POSTGRES_USER='user'`,
                `POSTGRES_URL='postgres://\${POSTGRES_USER}@db'`,
                `PRODUCT='tx'`,
                `B='tx'`,
                `A='user'`,
                '',
            ].join('\n')
        );
    });

    it.each([
        ['the template', 'A=1\nB=2\nexport A=1\n', 'A'],
        ['the template and the build', 'PRODUCT=tx\n', 'PRODUCT'],
    ])('refuses a variable set twice by %s', async (_, template, name) => {
        const dir = createProject(anySchema, { '.env.example': template });
        const { exitCode, stderr } = await runCli(dir);

        expect(exitCode).toBe(1);
        expect(stderr).toContain('twice');
        expect(stderr).toMatch(new RegExp(String.raw`\b${name}\b`));
        expect(readdirSync(dir)).not.toContain('.env');
    });

    it.each(['A', 'PRODUCT'])('refuses a derived %s that is already set', async (name) => {
        const dir = createProject(`{ product: 'tx', schema: z.object({}), derived: () => ({ ${name}: 'new' }) }`, {
            '.env.example': 'A=1\n',
        });

        await expect(runCli(dir)).resolves.toMatchObject({
            exitCode: 1,
            stderr: `${name} set twice: PRODUCT and \`derived\` cannot replace a variable that is already set`,
        });
    });

    it.each([
        ['a number', `() => ({ POSTGRES_UID: 1000 })`, 'at POSTGRES_UID'],
        ['undefined', `() => ({ POSTGRES_UID: undefined })`, 'at POSTGRES_UID'],
        ['nothing', `() => { 'no return'; }`, 'received undefined'],
    ])('refuses a derived value that is %s', async (_, derived, reason) => {
        const dir = createProject(`{ product: 'tx', schema: z.object({}), derived: ${derived} }`, {
            '.env.example': '',
        });
        const { exitCode, stderr } = await runCli(dir);

        expect(exitCode).toBe(1);
        expect(stderr).toContain('`derived` must return strings by name');
        expect(stderr).toContain(reason);
    });

    it('checks the final values against the schema and names the variable, not its value', async () => {
        fakeSsm({ 'tx-url': 'hidden-value' });

        const dir = createProject(`{ product: 'tx', schema: z.object({ URL: z.url(), KEY: z.string() }) }`, {
            '.env.example': 'URL=ssm:url\n',
        });
        const { exitCode, stderr } = await runCli(dir);

        expect(exitCode).toBe(1);
        expect(stderr).toContain('.env.example does not match the schema');
        expect(stderr).toContain('at URL');
        expect(stderr).toContain('at KEY');
        expect(stderr).not.toContain('hidden-value');
    });

    it('refuses a variable that a strict schema does not list', async () => {
        const dir = createProject(`{ product: 'tx', schema: z.strictObject({ PRODUCT: z.string() }) }`, {
            '.env.example': 'TYPO=1\n',
        });
        const { exitCode, stderr } = await runCli(dir);

        expect(exitCode).toBe(1);
        expect(stderr).toContain('"TYPO"');
    });

    it.each([
        ['`derived`', 'SyntaxError', `schema: z.object({}), derived: ({ SECRET }) => JSON.parse(SECRET)`],
        ['`derived`', 'SyntaxError', `schema: z.object({}), derived: async ({ SECRET }) => JSON.parse(SECRET)`],
        ['The schema', 'SyntaxError', `schema: z.object({ SECRET: z.string().refine((s) => JSON.parse(s)) })`],
        ['The schema', 'SyntaxError', `schema: z.object({ SECRET: z.string().refine(async (s) => JSON.parse(s)) })`],
    ])('tells where %s threw a %s, but hides the message, as it may quote a secret', async (label, name, config) => {
        fakeSsm({ 'tx-secret': 'hidden-value' });

        const dir = createProject(`{ product: 'tx', ${config} }`, { '.env.example': 'SECRET=ssm:secret\n' });
        const { exitCode, stderr } = await runCli(dir);

        expect(exitCode).toBe(1);
        expect(stderr.replace(/:\d+:\d+/, ':<line>:<column>')).toBe(
            `${label} threw ${name} at env.config.mjs:<line>:<column>. Its message may quote a secret, so it is hidden.`
        );
    });

    it('refuses a derived that throws something other than an error', async () => {
        const dir = createProject(`{ product: 'tx', schema: z.object({}), derived: () => { throw null; } }`, {
            '.env.example': '',
        });

        await expect(runCli(dir)).resolves.toMatchObject({
            exitCode: 1,
            stderr: '`derived` threw object. Its message may quote a secret, so it is hidden.',
        });
    });

    it('prints the message of a BuildDotenvError that the config throws', async () => {
        const dir = createProject(
            `{ product: 'tx', schema: z.object({}), derived: () => { throw new BuildDotenvError('Start Docker first'); } }`,
            { '.env.example': '' }
        );

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 1, stderr: 'Start Docker first' });
    });

    it('waits for an async derived and an async schema', async () => {
        const dir = createProject(
            `{
                product: 'tx',
                schema: z.object({ B: z.string().refine(async (b) => b === '2') }),
                derived: async () => ({ B: '2' }),
            }`,
            { '.env.example': 'A=1\n' }
        );

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 0 });
        expect(readDotenv(dir)).toBe(`A='1'\nPRODUCT='tx'\nB='2'\n`);
    });

    it.each(['FOO-BAR', 'FOO BAR', 'FOO#BAR', '1FOO', ''])(
        'refuses the name "%s", in the template and in derived',
        async (name) => {
            const inTemplate = createProject(anySchema, { '.env.example': `A=1\nexport ${name}=hidden\n` });
            const inDerived = createProject(
                `{ product: 'tx', schema: z.object({}), derived: () => ({ '${name}': 'hidden' }) }`,
                { '.env.example': 'A=1\n' }
            );
            const refusal = {
                exitCode: 1,
                stderr: `"${name}" is not a variable name: use letters, digits and underscores, and no digit first`,
            };

            await expect(runCli(inTemplate)).resolves.toMatchObject(refusal);
            await expect(runCli(inDerived)).resolves.toMatchObject(refusal);
        }
    );

    it('writes the values as they are, not as the schema converts them', async () => {
        const dir = createProject(
            `{ product: 'tx', schema: z.object({ PORT: z.coerce.number(), HOST: z.string().default('db') }) }`,
            { '.env.example': 'PORT=0080\n' }
        );

        await runCli(dir);

        expect(readDotenv(dir)).toBe(`PORT='0080'\nPRODUCT='tx'\n`);
    });
});

describe('the .env file', () => {
    it('reads back the same in dotenv and bash', async () => {
        const secret = 'a"b`c`$HOME ${X} #d \\n \\ e\nsecond line ';

        fakeSsm({ 'tx-secret': secret });

        const dir = createProject(anySchema, { '.env.example': 'SECRET=ssm:secret\n' });

        await runCli(dir);

        expect(parse(readDotenv(dir))['SECRET']).toBe(secret);
        expect(execFileSync('bash', ['-c', '. ./.env && printf %s "$SECRET"'], { cwd: dir, encoding: 'utf8' })).toBe(
            secret
        );
    });

    it.each([
        ['a single quote', `it's hidden`],
        ['a carriage return', 'hidden\r\nvalue'],
        ['a NUL', 'hidden\0value'],
        ['a backslash at its end', 'hidden\\'],
    ])('refuses a value with %s, names the variable and keeps the old file', async (_, secret) => {
        fakeSsm({ 'tx-secret': secret });

        const dir = createProject(anySchema, { '.env.example': 'SECRET=ssm:secret\n', '.env': 'old' });

        await expect(runCli(dir)).resolves.toMatchObject({
            exitCode: 1,
            stderr: 'SECRET contains a single quote, a carriage return or a NUL, or ends in a backslash, which bash, Docker Compose and dotenv read differently',
        });
        expect(readDotenv(dir)).toBe('old');
    });

    it('replaces the read-only file of an earlier build', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n' });

        await runCli(dir);
        writeFileSync(path.join(dir, '.env.example'), 'A=2\n');

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 0 });
        expect(readDotenv(dir)).toBe(`A='2'\nPRODUCT='tx'\n`);
        expect(statSync(path.join(dir, '.env')).mode & 0o777).toBe(0o400);
        expect(new Set(readdirSync(dir))).toEqual(new Set(['.env', '.env.example', 'env.config.mjs']));
    });

    it('never writes secrets into an old file that others can read', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n', '.env': 'old' });
        const otherName = path.join(dir, 'other-name');

        chmodSync(path.join(dir, '.env'), 0o644);
        linkSync(path.join(dir, '.env'), otherName);

        await runCli(dir);

        expect(readFileSync(otherName, 'utf8')).toBe('old');
        expect(statSync(path.join(dir, '.env')).mode & 0o777).toBe(0o400);
    });

    it('creates the new file private from the start', async () => {
        const { writeFile } = await vi.importActual<typeof fs>('node:fs/promises');
        const modes: number[] = [];

        vi.mocked(fs.writeFile).mockImplementation(async (file, ...rest) => {
            await writeFile(file, ...rest);
            modes.push(statSync(file as string).mode & 0o777);
        });

        await runCli(createProject(anySchema, { '.env.example': 'A=1\n' }));

        expect(modes).toEqual([0o400]);
    });

    it('leaves no draft behind when it cannot replace .env', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n' });

        vi.mocked(fs.rename).mockRejectedValueOnce(new Error('cannot rename'));

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 1 });
        expect(new Set(readdirSync(dir))).toEqual(new Set(['.env.example', 'env.config.mjs']));
    });

    it.each([
        [
            'a directory',
            (dir: string): void => {
                mkdirSync(path.join(dir, '.env'));
            },
        ],
        [
            'a symlink to a directory',
            (dir: string): void => {
                mkdirSync(path.join(dir, 'folder'));
                symlinkSync('folder', path.join(dir, '.env'));
            },
        ],
    ])('refuses a .env that is %s before it asks SSM', async (_, prepare) => {
        const requests = fakeSsm({ 'tx-secret': 'hidden' });
        const dir = createProject(anySchema, { '.env.example': 'SECRET=ssm:secret\n' });

        prepare(dir);

        await expect(runCli(dir)).resolves.toEqual({
            exitCode: 1,
            stdout: '',
            stderr: '.env is a directory. Remove it, then run build-dotenv again.',
        });
        expect(requests).toEqual([]);
    });

    it('replaces a .env symlink that cannot be followed', async () => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n' });

        symlinkSync('.env', path.join(dir, '.env'));

        await expect(runCli(dir)).resolves.toMatchObject({ exitCode: 0 });
        expect(readDotenv(dir)).toBe(`A='1'\nPRODUCT='tx'\n`);
    });
});

/**
Runs as root. The project's files named in rootFiles, such as "." and ".env", are root's, and the rest another user's.
*/
async function runAsRoot(dir: string, rootFiles: readonly string[]): ReturnType<typeof runCli> {
    const { stat } = await vi.importActual<typeof fs>('node:fs/promises');

    vi.spyOn(process, 'geteuid').mockReturnValue(0);
    vi.mocked(fs.stat).mockImplementation(async (file) => {
        const name = path.relative(dir, String(file)) || '.';

        return Object.assign(await stat(file), { uid: rootFiles.includes(name) ? 0 : 1000 });
    });

    return runCli(dir);
}

describe('run as root', () => {
    const refusal =
        "Refusing to build .env as root: this directory or its .env belongs to another user. Run build-dotenv as the directory's owner.";

    it.each([
        ['a directory of another user', [], {}],
        ['a .env of another user', ['.'], { '.env': 'old' }],
    ])('refuses %s before it asks SSM', async (_, rootFiles, files) => {
        const requests = fakeSsm({ 'tx-secret': 'hidden' });
        const dir = createProject(anySchema, { '.env.example': 'SECRET=ssm:secret\n', ...files });

        await expect(runAsRoot(dir, rootFiles)).resolves.toEqual({ exitCode: 1, stdout: '', stderr: refusal });
        expect(requests).toEqual([]);
    });

    it('refuses before it loads the config', async () => {
        const dir = createProject(`(() => { throw new Error('the config ran'); })()`, { '.env.example': 'A=1\n' });

        await expect(runAsRoot(dir, [])).resolves.toEqual({ exitCode: 1, stdout: '', stderr: refusal });
    });

    it.each([
        ['without a .env', ['.'], {}],
        ['over its own .env', ['.', '.env'], { '.env': 'old' }],
    ])('builds in its own directory %s', async (_, rootFiles, files) => {
        const dir = createProject(anySchema, { '.env.example': 'A=1\n', ...files });

        await expect(runAsRoot(dir, rootFiles)).resolves.toMatchObject({ exitCode: 0 });
        expect(readDotenv(dir)).toBe(`A='1'\nPRODUCT='tx'\n`);
    });
});

describe('pnpmAuth in a build', () => {
    it.each([
        ['missing', '', 'from-shell'],
        ['blank', 'GITHUB_TOKEN=\n', 'from-shell'],
        ['fetched', 'GITHUB_TOKEN=ssm:github-token\n', 'from-ssm'],
    ])('signs pnpm in when GITHUB_TOKEN is %s', async (_, template, authToken) => {
        vi.stubEnv('GITHUB_TOKEN', 'from-shell');
        fakeSsm({ 'tx-github-token': 'from-ssm' });

        const dir = createProject(`{ product: 'tx', schema: z.object({}), derived: pnpmAuth({ scope: '@acme' }) }`, {
            '.env.example': template,
        });

        await runCli(dir);

        expect(parse(readDotenv(dir))['PNPM_CONFIG__AUTH']).toBe(
            `{"https://npm.pkg.github.com":{"@acme":{"authToken":"${authToken}"}}}`
        );
    });

    it('supports custom registry URL (stripping trailing slashes) and custom token variable name', async () => {
        vi.stubEnv('NPM_TOKEN', 'npm-shell-token');

        const dir = createProject(
            `{
                product: 'tx',
                schema: z.object({}),
                derived: pnpmAuth({
                    scope: '@acme',
                    registry: 'https://registry.npmjs.org/',
                    tokenVar: 'NPM_TOKEN',
                }),
            }`,
            { '.env.example': '' }
        );

        await runCli(dir);

        expect(parse(readDotenv(dir))['PNPM_CONFIG__AUTH']).toBe(
            `{"https://registry.npmjs.org":{"@acme":{"authToken":"npm-shell-token"}}}`
        );
    });

    it.each(['', undefined])('leaves the sign-in out without any token', async (shellToken) => {
        vi.stubEnv('GITHUB_TOKEN', shellToken);

        const dir = createProject(`{ product: 'tx', schema: z.object({}), derived: pnpmAuth({ scope: '@acme' }) }`, {
            '.env.example': 'GITHUB_TOKEN=\n',
        });

        await runCli(dir);

        expect(readDotenv(dir)).toBe(`GITHUB_TOKEN=''\nPRODUCT='tx'\n`);
    });
});

describe('--check-templates', () => {
    const config = `{
        product: 'tx',
        environments: {
            dev: { schema: z.object({ KEY: z.string().min(1) }), derived: pnpmAuth({ scope: '@acme' }) },
            // The SSM parameter's full name stands in for KEY's value.
            prod: { schema: z.object({ KEY: z.literal('tx-key'), TARGET_GROUP: z.string().min(1) }), derived: pnpmAuth({ scope: '@acme' }) },
        },
    }`;
    const templates = {
        '.env.dev.example': 'GITHUB_TOKEN=ssm:github-token\nKEY=ssm:key\n',
        '.env.prod.example': 'GITHUB_TOKEN=ssm:github-token\nKEY=ssm:key\nTARGET_GROUP=blue\n',
    };

    it('checks every environment without fetching secrets or writing .env', async () => {
        const requests = fakeSsm({});
        const dir = createProject(config, templates);

        await expect(runCli(dir, '--check-templates')).resolves.toEqual({
            exitCode: 0,
            stdout: 'Checked .env.dev.example, .env.prod.example',
            stderr: '',
        });
        expect(requests).toEqual([]);
        expect(new Set(readdirSync(dir))).toEqual(new Set(['.env.dev.example', '.env.prod.example', 'env.config.mjs']));
    });

    it('refuses a template whose environment is not in the config', async () => {
        const dir = createProject(config, { ...templates, '.env.staging.example': 'KEY=1\n' });

        await expect(runCli(dir, '--check-templates')).resolves.toMatchObject({
            exitCode: 1,
            stderr: 'Environment "staging" is not in the config. Available: dev, prod',
        });
    });

    it('refuses a template that does not match its schema', async () => {
        const dir = createProject(config, { ...templates, '.env.prod.example': templates['.env.dev.example'] });
        const { exitCode, stderr } = await runCli(dir, '--check-templates');

        expect(exitCode).toBe(1);
        expect(stderr).toMatch(/^\.env\.prod\.example does not match the schema/);
        expect(stderr).toContain('at TARGET_GROUP');
    });

    it('checks the one environment of a config without named environments', async () => {
        const dir = createProject(anySchema, { '.env.example': 'KEY=ssm:key\n' });

        await expect(runCli(dir, '--check-templates')).resolves.toEqual({
            exitCode: 0,
            stdout: 'Checked .env.example',
            stderr: '',
        });
    });

    it('refuses a value that the .env cannot hold, and names its template', async () => {
        const dir = createProject(config, { ...templates, '.env.dev.example': "KEY=it's\n" });

        await expect(runCli(dir, '--check-templates')).resolves.toMatchObject({
            exitCode: 1,
            stderr: expect.stringMatching(/^\.env\.dev\.example: KEY contains a single quote/) as string,
        });
    });

    it('refuses a missing template', async () => {
        const dir = createProject(config, { '.env.dev.example': templates['.env.dev.example'] });

        await expect(runCli(dir, '--check-templates')).resolves.toMatchObject({
            exitCode: 1,
            stderr: `Template not found: ${path.join(dir, '.env.prod.example')}`,
        });
    });
});
