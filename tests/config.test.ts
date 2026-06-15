import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { z } from 'zod';

import { defineConfig } from '@/config.js';

function withCwd(files: Record<string, string>, test: () => void): void {
    const originalCwd = process.cwd();
    const dir = mkdtempSync(path.join(originalCwd, 'tmp-config-test-'));

    try {
        for (const [filePath, contents] of Object.entries(files)) {
            const fullPath = path.join(dir, filePath);
            const directory = path.dirname(fullPath);

            if (!existsSync(directory)) {
                mkdirSync(directory, { recursive: true });
            }

            writeFileSync(fullPath, contents);
        }

        process.chdir(dir);

        test();
    } finally {
        process.chdir(originalCwd);
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('defineConfig', () => {
    it('returns parsed configs for valid multi-env input', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
            PORT: z.coerce.number(),
        });

        withCwd({ '.env.dev.example': 'DATABASE_URL=postgres://localhost/db\nPORT=3000\n' }, () => {
            const config = defineConfig({
                product: 'myapp',
                envs: {
                    dev: {
                        schema,
                    },
                },
            });

            expect(config).toEqual({
                kind: 'multi',
                product: 'myapp',
                envConfigs: {
                    dev: {
                        env: 'dev',
                        product: 'myapp',
                        varsBySource: {
                            envs: [
                                ['DATABASE_URL', 'postgres://localhost/db'],
                                ['PORT', '3000'],
                            ],
                            ssm: [],
                            derived: [],
                            product: [['PRODUCT', 'myapp']],
                        },
                        schema,
                    },
                },
            });
        });
    });

    it('returns parsed config for single-env input', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        withCwd({ '.env.example': 'DATABASE_URL=postgres://localhost/db\n' }, () => {
            const config = defineConfig({
                product: 'myapp',
                schema,
                derived: {
                    POSTGRES_UID: '1000',
                },
            });

            expect(config).toEqual({
                kind: 'single',
                product: 'myapp',
                envConfig: {
                    env: '',
                    product: 'myapp',
                    varsBySource: {
                        envs: [['DATABASE_URL', 'postgres://localhost/db']],
                        ssm: [],
                        derived: [['POSTGRES_UID', '1000']],
                        product: [['PRODUCT', 'myapp']],
                    },
                    schema,
                },
            });
        });
    });

    it('throws on invalid product name', () => {
        expect(() =>
            defineConfig({
                product: 'My App',
                envs: {},
            })
        ).toThrow('Invalid product name (must be lowercase alphanumeric)');
    });

    it('throws on product name with hyphens', () => {
        expect(() =>
            defineConfig({
                product: 'my-app',
                envs: {},
            })
        ).toThrow('Invalid product name (must be lowercase alphanumeric)');
    });

    it('returns all named environments', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
            PORT: z.coerce.number(),
        });
        const prodSchema = z.object({
            DATABASE_URL: z.string(),
        });

        withCwd(
            {
                '.env.dev.example': 'DATABASE_URL=postgres://localhost/db\nPORT=3000\n',
                '.env.prod.example': 'DATABASE_URL=postgres://localhost/db\n',
            },
            () => {
                const config = defineConfig({
                    product: 'myapp',
                    envs: {
                        dev: { schema },
                        prod: { schema: prodSchema },
                    },
                });

                expect(config).toEqual({
                    kind: 'multi',
                    product: 'myapp',
                    envConfigs: {
                        dev: {
                            env: 'dev',
                            product: 'myapp',
                            varsBySource: {
                                envs: [
                                    ['DATABASE_URL', 'postgres://localhost/db'],
                                    ['PORT', '3000'],
                                ],
                                ssm: [],
                                derived: [],
                                product: [['PRODUCT', 'myapp']],
                            },
                            schema,
                        },
                        prod: {
                            env: 'prod',
                            product: 'myapp',
                            varsBySource: {
                                envs: [['DATABASE_URL', 'postgres://localhost/db']],
                                ssm: [],
                                derived: [],
                                product: [['PRODUCT', 'myapp']],
                            },
                            schema: prodSchema,
                        },
                    },
                });
            }
        );
    });

    it('throws when a configured env template file does not exist', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        withCwd({ '.env.dev.example': 'DATABASE_URL=postgres://localhost/db\n' }, () => {
            expect(() =>
                defineConfig({
                    product: 'myapp',
                    envs: {
                        dev: { schema },
                        staging: { schema },
                    },
                })
            ).toThrow('Env template file not found: .env.staging.example');
        });
    });

    it('keeps ssm-prefixed values in config keys', () => {
        const schema = z.object({
            API_KEY: z.string(),
        });

        withCwd({ '.env.dev.example': 'API_KEY=ssm:api-key\n' }, () => {
            const config = defineConfig({
                product: 'myapp',
                envs: {
                    dev: { schema },
                },
            });

            if (config.kind !== 'multi') {
                throw new Error('Expected multi config');
            }

            const devConfig = config.envConfigs.dev;

            if (!devConfig) {
                throw new Error('Expected dev config');
            }

            expect(devConfig.varsBySource).toEqual({
                envs: [],
                ssm: [['API_KEY', 'api-key']],
                derived: [],
                product: [['PRODUCT', 'myapp']],
            });
        });
    });

    it('throws when top-level schema and envs are both provided', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        expect(() =>
            defineConfig({
                product: 'myapp',
                schema,
                envs: {
                    dev: { schema },
                },
            })
        ).toThrow('`envs` is only valid in a multi-env config');
    });

    it('throws when top-level derived is provided without schema', () => {
        expect(() =>
            defineConfig({
                product: 'myapp',
                derived: {
                    POSTGRES_UID: '1000',
                },
            } as never)
        ).toThrow('A Zod object schema is required');
    });
});
