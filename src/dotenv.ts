import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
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
