import type { ZodObject } from 'zod';

export type EnvVar = readonly [key: string, value: string];

export const SSM_PREFIX = 'ssm:';

export type EnvDef = {
    schema: ZodObject;
    derived?: Record<string, string>;
};

type SingleEnvConfig = {
    product: string;
    schema: ZodObject;
    derived?: Record<string, string>;
    envs?: never;
};

type MultiEnvConfig = {
    product: string;
    envs: Record<string, EnvDef>;
    schema?: never;
    derived?: never;
};

export type EnvConfig = SingleEnvConfig | MultiEnvConfig;

export type ResolvedConfig = Readonly<EnvConfig>;
