import type { ZodObject } from 'zod';

/**
The final names and values: what we check and write.
*/
export type Variables = Readonly<Record<string, string>>;

/**
A value to fetch from SSM. The full name there is `<product>-<ssmParameter>`.
*/
export type SsmParameter = Readonly<{ ssmParameter: string }>;

/**
The checked-in example file: plain values, or names of secrets to fetch.
*/
export type Template = Readonly<Record<string, string | SsmParameter>>;

/**
What one .env must contain, plus values worked out during the build.
*/
export type Environment = Readonly<{
    schema: ZodObject;
    derived?: (variables: Variables) => Variables | Promise<Variables>;
}>;

/**
What we write in env.config.mjs: one environment, or named environments.
*/
export type Config = Readonly<{ product: string }> &
    (Environment | Readonly<{ environments: Readonly<Record<string, Environment>> }>);
