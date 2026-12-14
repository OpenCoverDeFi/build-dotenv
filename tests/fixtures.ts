import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type GetParametersCommand, type GetParametersResult, SSMClient } from '@aws-sdk/client-ssm';
import { beforeEach, expect, onTestFinished, vi } from 'vitest';

const imports = [
    `import { z } from '${import.meta.resolve('zod')}';`,
    `import { BuildDotenvError, defineConfig, pnpmAuth } from '${new URL('../src/index.ts', import.meta.url).href}';`,
].join('\n');

/**
Writes a project into its own temporary directory: the argument of defineConfig, and the project's other files.
*/
export function createProject(config: string, files: Readonly<Record<string, string>>): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'build-dotenv-'));

    onTestFinished(() => {
        rmSync(dir, { recursive: true });
    });

    const configFile = `${imports}\nexport default defineConfig(${config});\n`;

    const allFiles = { 'env.config.mjs': configFile, ...files };

    for (const [file, text] of Object.entries(allFiles)) {
        writeFileSync(path.join(dir, file), text);
    }

    return dir;
}

export function readDotenv(dir: string): string {
    return readFileSync(path.join(dir, '.env'), 'utf8');
}

/**
Answers every SSM request from these parameters. Returns the names each request asked for.
*/
export function fakeSsm(parameters: Readonly<Record<string, string>>): string[][] {
    type ParametersClient = {
        send: (command: GetParametersCommand) => Promise<Pick<GetParametersResult, 'Parameters'>>;
    };

    const requests: string[][] = [];

    vi.spyOn(SSMClient.prototype as ParametersClient, 'send').mockImplementation(({ input }) => {
        const { Names = [], WithDecryption } = input;

        requests.push(Names);

        return Promise.resolve({
            Parameters: Object.entries(parameters)
                .filter(([name]) => Names.includes(name))
                .map(([Name, value]) => ({ Name, Value: WithDecryption ? value : 'still encrypted' })),
        });
    });

    return requests;
}

/**
Points the real SSM client at a local server, which answers request number `request` with `answer`, and fakes the
timers. Returns the number of requests so far. A test can also make the server its instance metadata service.
*/
export async function localSsm(
    dir: string,
    answer: (response: ServerResponse, request: number) => void
): Promise<() => number> {
    let requests = 0;
    const ssm = createServer((_, response) => {
        requests += 1;
        answer(response, requests);
    });

    await once(ssm.listen(0, '127.0.0.1'), 'listening');
    onTestFinished(() => {
        ssm.closeAllConnections();
        ssm.close();
    });

    vi.spyOn(SSMClient.prototype, 'send').mockRestore();
    vi.stubEnv('AWS_CONFIG_FILE', path.join(dir, 'no-config'));
    vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', path.join(dir, 'no-credentials'));
    vi.stubEnv('AWS_IGNORE_CONFIGURED_ENDPOINT_URLS', undefined);
    vi.stubEnv('AWS_MAX_ATTEMPTS', '1'); // The package's three attempts win.
    vi.stubEnv('AWS_ENDPOINT_URL_SSM', `http://127.0.0.1:${String((ssm.address() as AddressInfo).port)}`);
    vi.stubEnv('AWS_REGION', 'eu-west-1');
    vi.stubEnv('AWS_PROFILE', undefined); // Which would skip the credentials below
    vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'fake');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'fake');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
        vi.useRealTimers();
    });

    return () => requests;
}

/**
Waits for each attempt to reach the server, then moves the clock on by its wait.
*/
export async function advanceThroughAttempts(requests: () => number, waits: readonly number[]): Promise<void> {
    for (const [index, wait] of waits.entries()) {
        await vi.waitFor(() => {
            expect(requests()).toBe(index + 1);
        });
        await vi.advanceTimersByTimeAsync(wait);
    }
}

// No test reaches AWS, not even one that forgets to fake its parameters.
beforeEach(() => {
    fakeSsm({});
});

/**
Runs the command-line tool in a directory, as `build-dotenv <args>` does.
*/
export async function runCli(
    dir: string,
    ...args: readonly string[]
): Promise<Readonly<{ exitCode: number; stdout: string; stderr: string }>> {
    const stdout = vi.spyOn(console, 'log').mockReset().mockReturnValue();
    const stderr = vi.spyOn(console, 'error').mockReset().mockReturnValue();
    const exit = vi
        .spyOn(process, 'exit')
        .mockReset()
        .mockReturnValue(undefined as never);

    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'build-dotenv', ...args]);
    vi.resetModules();

    await import('@/cli.js');

    return {
        exitCode: Number(exit.mock.lastCall?.[0] ?? 0),
        stdout: stdout.mock.calls.join('\n'),
        stderr: stderr.mock.calls.join('\n'),
    };
}
