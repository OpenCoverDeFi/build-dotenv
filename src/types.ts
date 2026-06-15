import type { ZodObject } from 'zod';

export type EnvKey = string;

export type EnvValue = string;

export type EnvVar = readonly [key: EnvKey, value: EnvValue];

export type EnvName = string;

export type EnvRecord = Readonly<Record<EnvKey, EnvValue>>;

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

export type VarsBySource = Readonly<{
    envs: readonly EnvVar[];
    ssm: readonly EnvVar[];
    derived: readonly EnvVar[];
    product: readonly EnvVar[];
}>;

export type EnvConfig = Readonly<{
    product: string;
    env: EnvName;
    varsBySource: VarsBySource;
    schema: ZodObject;
}>;

export type BuildDotenvConfig = Readonly<
    | {
          kind: 'single';
          product: string;
          envConfig: EnvConfig;
      }
    | {
          kind: 'multi';
          product: string;
          envConfigs: Readonly<Record<EnvName, EnvConfig>>;
      }
>;
