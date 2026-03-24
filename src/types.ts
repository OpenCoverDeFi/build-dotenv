import type { ZodObject } from "zod";

export const EnvType = {
    SSM: "SSM",
    FILE: "FILE",
    CONFIG: "CONFIG",
} as const;

export type EnvType = (typeof EnvType)[keyof typeof EnvType];

export type FileEnv = Readonly<{
    key: string;
    value: string;
    type: typeof EnvType.FILE;
}>;

export type SsmEnv = Readonly<{
    key: string;
    value: string;
    type: typeof EnvType.SSM;
}>;

export type ConfigEnv = Readonly<{
    key: string;
    value: string;
    type: typeof EnvType.CONFIG;
}>;

export type Env = FileEnv | SsmEnv | ConfigEnv;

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
