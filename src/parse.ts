import { EnvType, SSM_PREFIX, type ConfigEnv, type FileEnv, type ParseResult, type SsmEnv } from "./types.js";

export function classifyEntries(
    raw: Record<string, string>,
    derived: Readonly<Record<string, string>> = {},
): ParseResult {
    const { fileEntries, ssmRefs } = Object.entries(raw).reduce<{ fileEntries: FileEnv[]; ssmRefs: SsmEnv[] }>(
        (acc, [key, value]) =>
            value.startsWith(SSM_PREFIX)
                ? {
                      ...acc,
                      ssmRefs: [...acc.ssmRefs, { key, value: value.slice(SSM_PREFIX.length), type: EnvType.SSM }],
                  }
                : { ...acc, fileEntries: [...acc.fileEntries, { key, value, type: EnvType.FILE }] },
        { fileEntries: [], ssmRefs: [] },
    );
    const derivedEntries: ConfigEnv[] = Object.entries(derived).map(([key, value]) => ({
        key,
        value,
        type: EnvType.CONFIG,
    }));
    return { fileEntries, ssmRefs, derivedEntries };
}
