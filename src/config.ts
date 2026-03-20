import { ConfigError } from "./errors.js";
import type { EnvConfig, ResolvedConfig } from "./types.js";

export function defineConfig(config: EnvConfig): ResolvedConfig {
    const { product, envs } = config;

    if (!/^[a-z0-9]+$/.test(product)) {
        throw new ConfigError(`Invalid product name: "${product}" (must be lowercase alphanumeric)`);
    }

    return {
        product,
        envs: Object.fromEntries(
            Object.entries(envs).map(
                ([envName, envDef]) => [envName, { schema: envDef.schema, values: envDef.values ?? {} }] as const,
            ),
        ),
    };
}
