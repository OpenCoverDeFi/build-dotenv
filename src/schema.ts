import type { ZodObject } from "zod";

export type EnvDef = {
    schema: ZodObject;
    values?: Record<string, string>;
};

export type EnvConfig = {
    product: string;
    envs: Record<string, EnvDef>;
};

export type ResolvedEnvDef = Readonly<{
    schema: ZodObject;
    values: Readonly<Record<string, string>>;
}>;

export type ResolvedConfig = Readonly<{
    product: string;
    envs: Readonly<Record<string, ResolvedEnvDef>>;
}>;

export function defineConfig(config: EnvConfig): ResolvedConfig {
    const { product, envs } = config;

    if (!/^[a-z0-9]+$/.test(product)) {
        throw new Error(`Invalid product name: "${product}" (must be lowercase alphanumeric)`);
    }

    return {
        product, envs: Object.fromEntries(
            Object.entries(envs).map(([envName, envDef]) => [envName, { schema: envDef.schema, values: envDef.values ?? {} }] as const),
        )
    };
}
