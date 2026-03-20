import {
    EnvType,
    SSM_PREFIX,
    type ConfigEnv,
    type EnvEntry,
    type FileEnv,
    type ParseResult,
    type SsmEnv,
} from "./types.js";

export function classifyEntries(raw: Record<string, string>): ParseResult {
    const fileEntries: FileEnv[] = [];
    const ssmRefs: SsmEnv[] = [];

    for (const [key, value] of Object.entries(raw)) {
        if (value.startsWith(SSM_PREFIX)) {
            ssmRefs.push({ key, value: value.slice(SSM_PREFIX.length), type: EnvType.SSM });
        } else {
            fileEntries.push({ key, value, type: EnvType.FILE });
        }
    }

    return { fileEntries, ssmRefs };
}

export function mergeEntries(
    fileEntries: readonly FileEnv[],
    ssmEntries: readonly SsmEnv[],
    configValues: Readonly<Record<string, string>>,
): readonly EnvEntry[] {
    const configEntries: ConfigEnv[] = Object.entries(configValues).map(([key, value]) => ({
        key,
        value,
        type: EnvType.CONFIG,
    }));
    return [...fileEntries, ...ssmEntries, ...configEntries];
}
