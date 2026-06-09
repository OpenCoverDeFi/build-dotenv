export { buildDotEnv, defineSchemaConfig as parseSchemaConfig } from './env.js';

export { BuildDotenvError } from './errors.js';

export { SSM_PREFIX } from './types.js';

export type {
    EnvKey,
    EnvValue,
    EnvVar,
    ParsedSchemaConfig,
    Schema,
    SchemaConfig,
    SchemaEnv,
    SchemaFilePath,
    SchemaConfig as EnvConfig,
    Schema as EnvDef,
} from './types.js';
