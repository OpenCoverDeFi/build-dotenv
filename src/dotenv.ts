import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, rename, rm, writeFile } from 'node:fs/promises';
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

async function lstatIfAny(file: string): Promise<Stats | undefined> {
    try {
        return await lstat(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return;
        }

        throw error;
    }
}

/**
Refuses a .env that the build would replace badly. As root, it would leave a .env that only root can read, which the
owner's crons cannot.
*/
export async function checkDotenvTarget(dir: string): Promise<void> {
    const dotenv = await lstatIfAny(path.join(dir, '.env'));

    // Windows has no process.getuid.
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
        const { uid } = await lstat(dir);

        if (uid !== 0 || dotenv?.isSymbolicLink() || (dotenv?.uid ?? 0) !== 0) {
            throw new BuildDotenvError(
                "Refusing to build .env as root: this directory or its .env belongs to another user, or .env is a symlink. Run build-dotenv as the directory's owner."
            );
        }
    }

    if (dotenv?.isDirectory()) {
        throw new BuildDotenvError('.env is a directory. Remove it, then run build-dotenv again.');
    }
}

/**
Writes a new private file and renames it over the old .env. Writing into the old one would fail, as it is read-only,
and would show the secrets to whoever can read it.
*/
export async function writeDotenv(dir: string, variables: Variables): Promise<void> {
    const text = Object.entries(variables)
        .map(([name, value]) => formatLine(name, value))
        .join('');
    const draft = path.join(dir, `.env.${randomUUID()}`);

    try {
        await writeFile(draft, text, { mode: 0o400 });
        await rename(draft, path.join(dir, '.env'));
    } catch (error) {
        await rm(draft, { force: true });

        throw error;
    }
}
