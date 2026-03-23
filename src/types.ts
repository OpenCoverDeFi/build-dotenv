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
    derivedEntries: readonly ConfigEnv[];
}>;

export const SSM_PREFIX = "ssm:";

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export type ValidationIssue = Readonly<{ path: string; message: string }>;

export type ValidationFailure =
    | { readonly kind: "missing"; readonly keys: readonly string[] }
    | { readonly kind: "schema"; readonly issues: readonly ValidationIssue[] };

// ── Config types ────────────────────────────────────────────────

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
    envs: Readonly<Partial<Record<string, ResolvedEnvDef>>>;
}>;
