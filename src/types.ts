import type { ZodObject } from 'zod';

export type EnvKey = string;

export type EnvValue = string;

export type EnvVar = readonly [key: EnvKey, value: EnvValue];

export type Env = string;

export type EnvRecord = Readonly<Record<EnvKey, EnvValue>>;

export type TemplateFile = '.env.example' | `.env.${Env}.example`;

export type Schema = {
    schema: ZodObject;
    derived?: Record<EnvKey, EnvValue>;
};

type SingleSchemaConfig = { product: string } & Schema;

type MultiSchemaConfig = {
    product: string;
    envs: Record<Env, Schema>;
};

export type SchemaConfig = SingleSchemaConfig | MultiSchemaConfig;

export type EnvVars = Readonly<{
    envs: readonly EnvVar[];
    ssm: readonly EnvVar[];
    derived: readonly EnvVar[];
    product: readonly EnvVar[];
}>;

export type EnvConfig = Readonly<{
    product: string;
    env: Env;
    vars: EnvVars;
    schema: ZodObject;
}>;

export type Configs = Readonly<
    | {
          kind: 'single';
          product: string;
          env: EnvConfig;
      }
    | {
          kind: 'multi';
          product: string;
          envs: Readonly<Record<Env, EnvConfig>>;
      }
>;
