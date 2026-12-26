import { z } from 'zod';

import { BuildDotenvError } from './errors.js';
import type { Variables } from './types.js';

const DEFAULT_REGISTRY = 'https://npm.pkg.github.com';
const DEFAULT_TOKEN_VAR = 'GITHUB_TOKEN';

const optionsSchema = z.strictObject({
    scope: z.string().regex(/^@[A-Za-z0-9._-]+$/, 'must start with @ and name an npm scope'),
    registry: z.url().optional(),
    tokenVar: z
        .string()
        .regex(/^[A-Za-z_]\w*$/, 'must be a shell variable name')
        .optional(),
});

export type PnpmAuthOptions = Readonly<{
    scope: string;
    registry?: string;
    tokenVar?: string;
}>;

/**
Returns a `derived` function that emits `PNPM_CONFIG__AUTH` for pnpm's private registry sign-in.
Reads the token from the template's `tokenVar` (default `GITHUB_TOKEN`) or, when that is missing or blank,
from the shell environment. Without either there is nothing to add.
*/
export function pnpmAuth(options: PnpmAuthOptions): (variables: Variables) => Variables {
    const parsed = optionsSchema.safeParse(options);

    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue.path.length > 0 ? ` at ${issue.path.join('.')}` : '';

        throw new BuildDotenvError(`Invalid pnpmAuth options${where}: ${issue.message}`);
    }

    const { scope, tokenVar = DEFAULT_TOKEN_VAR } = parsed.data;
    let registry = parsed.data.registry ?? DEFAULT_REGISTRY;

    while (registry.endsWith('/')) {
        registry = registry.slice(0, -1);
    }

    return (variables: Variables): Variables => {
        const authToken = variables[tokenVar] || process.env[tokenVar];

        if (!authToken) {
            return {};
        }

        return {
            PNPM_CONFIG__AUTH: JSON.stringify({ [registry]: { [scope]: { authToken } } }),
        };
    };
}
