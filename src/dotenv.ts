import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, rename, rm, stat, writeFile } from 'node:fs/promises';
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

async function ifExists(read: Promise<Stats>): Promise<Stats | undefined> {
    try {
        return await read;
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
    const file = path.join(dir, '.env');
    const dotenv = await ifExists(lstat(file));

    // The effective user, so a setuid wrapper is root too. Windows has no process.geteuid.
    if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
        const { uid } = await lstat(dir);

        if (uid !== 0 || dotenv?.isSymbolicLink() || (dotenv?.uid ?? 0) !== 0) {
            throw new BuildDotenvError(
                "Refusing to build .env as root: this directory or its .env belongs to another user, or .env is a symlink. Run build-dotenv as the directory's owner."
            );
        }
    }

    // Stat follows a symlink, so a symlink to a directory counts too.
    const target = await ifExists(stat(file));

    if (target?.isDirectory()) {
        throw new BuildDotenvError('.env is a directory. Remove it, then run build-dotenv again.');
    }
}

/**
Writes a new private file and renames it over the old .env. Writing into the old one would fail, as it is read-only,
and would show the secrets to whoever can read it. The target is checked again just before the rename, as its owner
could have changed while SSM answered.
*/
export async function writeDotenv(dir: string, variables: Variables): Promise<void> {
    const text = Object.entries(variables)
        .map(([name, value]) => formatLine(name, value))
        .join('');
    const draft = path.join(dir, `.env.${randomUUID()}`);

    try {
        await writeFile(draft, text, { mode: 0o400 });
        await checkDotenvTarget(dir);
        await rename(draft, path.join(dir, '.env'));
    } catch (error) {
        await rm(draft, { force: true });

        throw error;
    }
}
