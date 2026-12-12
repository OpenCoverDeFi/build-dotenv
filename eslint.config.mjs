import { defineConfig } from 'eslint/config';
import opencover from 'eslint-config-opencover';

export default defineConfig([
    opencover,
    {
        // The command-line tool prints which template it used.
        files: ['src/cli.ts'],
        rules: {
            'no-console': ['error', { allow: ['log', 'error'] }],
        },
    },
]);
