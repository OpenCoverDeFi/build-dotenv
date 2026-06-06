import type { ZodObject } from "zod";

export type EnvVar = Readonly<{
    key: string;
    value: string;
}>;

export const SSM_PREFIX = "ssm:";

export type EnvDef = {
    schema: ZodObject;
    derived?: Record<string, string>;
};

export type EnvConfig = {
    product: string;
    envs: Record<string, EnvDef>;
};

export type ResolvedEnvDef = Readonly<{
    schema: ZodObject;
    derived?: Readonly<Record<string, string>>;
}>;

export type ResolvedConfig = Readonly<{
    product: string;
    envs: Readonly<Record<string, ResolvedEnvDef>>;
}>;
