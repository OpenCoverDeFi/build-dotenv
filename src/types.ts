import type { ZodObject } from 'zod';

export type EnvKey = string;

export type EnvValue = string;

export type EnvVar = readonly [key: EnvKey, value: EnvValue];

export type SchemaEnv = string;

export type SchemaFilePath = '.env.schema' | `.env.${SchemaEnv}.schema`;

export const SSM_PREFIX = 'ssm:';

export type Schema = {
    schema: ZodObject;
    derived?: Record<EnvKey, EnvValue>;
};

export type SchemaConfig = { product: string } & (
    | (Schema & { envs?: never })
    | { envs: Record<SchemaEnv, Schema>; schema?: never; derived?: never }
);

export type ParsedSchemaConfig = Readonly<{
    product: string;
    schemaFilePath: SchemaFilePath;
    schema: ZodObject;
    derived: Readonly<Record<EnvKey, EnvValue>>;
}>;

export type EnvRecord = Readonly<Record<EnvKey, EnvValue>>;

export type SchemaVariables = Readonly<{
    fileEnvs: readonly EnvVar[];
    ssmRefs: readonly EnvVar[];
    schemaKeys: readonly EnvKey[];
}>;