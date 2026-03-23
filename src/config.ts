import { ConfigError } from "./errors.js";
import type { EnvConfig, ResolvedConfig } from "./types.js";

export function defineEnvSchema(config: EnvConfig): ResolvedConfig {
    const { product, envs } = config;

    if (!/^[a-z0-9]+$/.test(product)) {
        throw new ConfigError(`Invalid product name: "${product}" (must be lowercase alphanumeric)`);
    }

    return { product, envs };
}
