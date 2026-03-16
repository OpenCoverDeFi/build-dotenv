import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { stringify } from "envfile";

export type EnvEntry = Readonly<{
    key: string;
    value: string;
    source: "ssm" | "file";
}>;

export function writeEnvFile(dir: string, entries: readonly EnvEntry[]): void {
    const record = Object.fromEntries(entries.map((e) => [e.key, e.value]));
    writeFileSync(join(dir, ".env"), stringify(record));
}
