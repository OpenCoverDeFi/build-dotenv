import type { ZodObject } from 'zod';

export type EnvKey = string;

export type EnvValue = string;

export type EnvVar = readonly [key: EnvKey, value: EnvValue];

export type EnvName = string;

export type TemplateFile = '.env.example' | `.env.${EnvName}.example`;

export type EnvSchema = {
    schema: ZodObject;
    derived?: Record<EnvKey, EnvValue>;
};

type SingleSchemaConfig = { product: string } & EnvSchema;

type MultiSchemaConfig = {
    product: string;
    envs: Record<EnvName, EnvSchema>;
};

export type SchemaConfig = SingleSchemaConfig | MultiSchemaConfig;

export type EnvVars = Readonly<{
    plain: readonly EnvVar[];
    ssm: readonly EnvVar[];
    derived: readonly EnvVar[];
    product: readonly EnvVar[];
}>;

export type Env = Readonly<{
    product: string;
    env: EnvName;
    envVars: EnvVars;
    schema: ZodObject;
}>;

export type BuildDotenv = Readonly<
    | {
          kind: 'single';
          product: string;
          env: Env;
      }
    | {
          kind: 'multi';
          product: string;
          env: Readonly<Partial<Record<EnvName, Env>>>;
      }
>;
