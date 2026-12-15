import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { BuildDotenvError } from './errors.js';
import type { Variables } from './types.js';

export function checkName(name: string): void {
    if (!/^[A-Za-z_]\w*$/.test(name)) {
        throw new BuildDotenvError(
            `"${name}" is not a variable name: use letters, digits and underscores, and no digit first`
        );
    }
}

function formatLine(name: string, value: string): string {
    checkName(name);

    if (/['\r\0]|\\$/.test(value)) {
        throw new BuildDotenvError(
            `${name} contains a single quote, a carriage return or a NUL, or ends in a backslash, which bash, Docker Compose and dotenv read differently`
        );
    }

    return `${name}='${value}'\n`;
}

// Follows a symlink. A .env that is missing, or a symlink that cannot be followed, counts as missing.
async function statDotenv(dir: string): Promise<Stats | undefined> {
    try {
        return await stat(path.join(dir, '.env'));
    } catch {
        return;
    }
}

/**
Refuses to build where the new .env would be wrong. As root, it would be root's, and the directory's owner could not
read it.
*/
export async function checkDotenv(dir: string): Promise<void> {
    const dotenv = await statDotenv(dir);

    // The effective user, so a setuid wrapper is root too. Windows has no process.geteuid.
    if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
        const { uid } = await stat(dir);

        if (uid !== 0 || (dotenv?.uid ?? 0) !== 0) {
            throw new BuildDotenvError(
                "Refusing to build .env as root: this directory or its .env belongs to another user. Run build-dotenv as the directory's owner."
            );
        }
    }

    if (dotenv?.isDirectory()) {
        throw new BuildDotenvError('.env is a directory. Remove it, then run build-dotenv again.');
    }
}

export function formatDotenv(variables: Variables): string {
    return Object.entries(variables)
        .map(([name, value]) => formatLine(name, value))
        .join('');
}

/**
Writes a new private file and renames it over the old .env. Writing into the old one would fail, as it is read-only,
and would show the secrets to whoever can read it.
*/
export async function writeDotenv(dir: string, text: string): Promise<void> {
    const draft = path.join(dir, `.env.${randomUUID()}`);

    try {
        await writeFile(draft, text, { mode: 0o400 });
        await rename(draft, path.join(dir, '.env'));
    } catch (error) {
        await rm(draft, { force: true });

        throw error;
    }
}
