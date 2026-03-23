import { describe, it, expect } from "vitest";
import { z } from "zod";

import { defineEnvSchema } from "@/config.js";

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
        expect(config.envs["dev"]?.schema).toBeDefined();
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

        expect(Object.keys(config.envs)).toEqual(["dev", "prod"]);
    });
});
