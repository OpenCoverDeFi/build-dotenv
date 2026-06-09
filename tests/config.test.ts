import { describe, it, expect } from 'vitest';
import { z } from 'zod';

import { defineSchemaConfig } from '@/env.js';

describe('parseSchemaConfig', () => {
    it('returns parsed config for valid multi-env input', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
            PORT: z.coerce.number(),
        });

        const config = defineSchemaConfig({
            product: 'myapp',
            envs: {
                dev: {
                    schema,
                },
            },
        });

        expect(config.product).toBe('myapp');
        expect(config.schemaFilePath).toBe('.env.dev.schema');
        expect(config.schema).toBe(schema);
        expect(config.derived).toEqual({});
    });

    it('returns parsed config for single-env input', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        const config = defineSchemaConfig({
            product: 'myapp',
            schema,
            derived: {
                POSTGRES_UID: '1000',
            },
        });

        expect(config.product).toBe('myapp');
        expect(config.schemaFilePath).toBe('.env.schema');
        expect(config.schema).toBe(schema);
        expect(config.derived).toEqual({ POSTGRES_UID: '1000' });
    });

    it('throws on invalid product name', () => {
        expect(() =>
            defineSchemaConfig({
                product: 'My App',
                envs: {},
            })
        ).toThrow('Invalid product name');
    });

    it('throws on product name with hyphens', () => {
        expect(() =>
            defineSchemaConfig({
                product: 'my-app',
                envs: {},
            })
        ).toThrow('Invalid product name');
    });

    it('selects a named environment', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
            PORT: z.coerce.number(),
        });
        const prodSchema = z.object({
            DATABASE_URL: z.string(),
        });

        const config = defineSchemaConfig(
            {
                product: 'myapp',
                envs: {
                    dev: { schema },
                    prod: { schema: prodSchema },
                },
            },
            'prod'
        );

        expect(config.schemaFilePath).toBe('.env.prod.schema');
        expect(config.schema).toBe(prodSchema);
    });

    it('throws when top-level schema and envs are both provided', () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        expect(() =>
            defineSchemaConfig({
                product: 'myapp',
                schema,
                envs: {
                    dev: { schema },
                },
            } as never)
        ).toThrow('either top-level schema/derived or envs');
    });

    it('throws when top-level derived is provided without schema', () => {
        expect(() =>
            defineSchemaConfig({
                product: 'myapp',
                derived: {
                    POSTGRES_UID: '1000',
                },
            } as never)
        ).toThrow('requires a top-level schema');
    });
});
