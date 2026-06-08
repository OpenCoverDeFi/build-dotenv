import { describe, it, expect } from "vitest";
import { z } from "zod";

import { defineEnvSchema } from "@/env.js";

describe("defineEnvSchema", () => {
    it("returns resolved config for valid input", () => {
        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: {
                    schema: z.object({
                        DATABASE_URL: z.string(),
                        PORT: z.coerce.number(),
                    }),
                },
            },
        });

        expect(config.product).toBe("myapp");

        const envs = config.envs;

        if (!envs) {
            throw new Error("Expected multi-env config");
        }

        expect(envs["dev"]?.schema).toBeDefined();
    });

    it("returns resolved config for single-env input", () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        const config = defineEnvSchema({
            product: "myapp",
            schema,
            derived: {
                POSTGRES_UID: "1000",
            },
        });

        expect(config.product).toBe("myapp");

        if ("envs" in config) {
            throw new Error("Expected single-env config");
        }

        expect(config.schema).toBe(schema);
        expect(config.derived).toEqual({ POSTGRES_UID: "1000" });
    });

    it("throws on invalid product name", () => {
        expect(() =>
            defineEnvSchema({
                product: "My App",
                envs: {},
            }),
        ).toThrow("Invalid product name");
    });

    it("throws on product name with hyphens", () => {
        expect(() =>
            defineEnvSchema({
                product: "my-app",
                envs: {},
            }),
        ).toThrow("Invalid product name");
    });

    it("handles multiple environments", () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
            PORT: z.coerce.number(),
        });

        const config = defineEnvSchema({
            product: "myapp",
            envs: {
                dev: { schema },
                prod: { schema },
            },
        });

        const envs = config.envs;

        if (!envs) {
            throw new Error("Expected multi-env config");
        }

        expect(Object.keys(envs)).toEqual(["dev", "prod"]);
    });

    it("throws when top-level schema and envs are both provided", () => {
        const schema = z.object({
            DATABASE_URL: z.string(),
        });

        expect(() =>
            defineEnvSchema({
                product: "myapp",
                schema,
                envs: {
                    dev: { schema },
                },
            } as never),
        ).toThrow("either top-level schema/derived or envs");
    });

    it("throws when top-level derived is provided without schema", () => {
        expect(() =>
            defineEnvSchema({
                product: "myapp",
                derived: {
                    POSTGRES_UID: "1000",
                },
            } as never),
        ).toThrow("requires a top-level schema");
    });
});
