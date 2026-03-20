import type { ZodObject } from "zod";

// ── Env entry types ─────────────────────────────────────────────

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

export type EnvEntry = FileEnv | SsmEnv | ConfigEnv;

export type ParseResult = Readonly<{
    fileEntries: readonly FileEnv[];
    ssmRefs: readonly SsmEnv[];
}>;

export const SSM_PREFIX = "ssm:";

// ── Config types ────────────────────────────────────────────────

export type EnvDef = {
    schema: ZodObject;
    values?: Record<string, string>;
};

export type EnvConfig = {
    product: string;
    envs: Record<string, EnvDef>;
};

export type ResolvedEnvDef = Readonly<{
    schema: ZodObject;
    values: Readonly<Record<string, string>>;
}>;

export type ResolvedConfig = Readonly<{
    product: string;
    envs: Readonly<Record<string, ResolvedEnvDef>>;
}>;
