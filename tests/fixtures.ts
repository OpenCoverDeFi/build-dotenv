import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type GetParametersCommand, type GetParametersResult, SSMClient } from '@aws-sdk/client-ssm';
import { beforeEach, onTestFinished, vi } from 'vitest';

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
Answers every SSM request from these parameters, after calling onRequest. Returns the names each request asked for.
*/
export function fakeSsm(parameters: Readonly<Record<string, string>>, onRequest = (): void => {}): string[][] {
    type ParametersClient = {
        send: (command: GetParametersCommand) => Promise<Pick<GetParametersResult, 'Parameters'>>;
    };

    const requests: string[][] = [];

    vi.spyOn(SSMClient.prototype as ParametersClient, 'send').mockImplementation(({ input }) => {
        const { Names = [], WithDecryption } = input;

        requests.push(Names);
        onRequest();

        return Promise.resolve({
            Parameters: Object.entries(parameters)
                .filter(([name]) => Names.includes(name))
                .map(([Name, value]) => ({ Name, Value: WithDecryption ? value : 'still encrypted' })),
        });
    });

    return requests;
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

    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'build-dotenv', ...args]);
    vi.resetModules();

    await import('@/cli.js');

    const exitCode = Number(process.exitCode ?? 0);

    process.exitCode = undefined;

    return { exitCode, stdout: stdout.mock.calls.join('\n'), stderr: stderr.mock.calls.join('\n') };
}
