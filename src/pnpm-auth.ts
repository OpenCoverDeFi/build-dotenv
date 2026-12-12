import type { Variables } from './types.js';

/**
Registry sign-in for pnpm, for use in `derived`. The token is the template's GITHUB_TOKEN or, when that is missing or
blank, the shell's. Without either there is nothing to add.
*/
export function pnpmAuth(variables: Variables): Variables {
    const authToken = variables['GITHUB_TOKEN'] || process.env['GITHUB_TOKEN'];

    if (!authToken) {
        return {};
    }

    return {
        PNPM_CONFIG__AUTH: JSON.stringify({ 'https://npm.pkg.github.com': { '@OpenCoverDeFi': { authToken } } }),
    };
}
