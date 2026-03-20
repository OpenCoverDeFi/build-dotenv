export class ConfigError extends Error {
    constructor(
        public readonly detail: string,
    ) {
        super(`Invalid config: ${detail}`);
        this.name = this.constructor.name;
    }
}

export class ExampleFileError extends Error {
    constructor(
        public readonly env: string,
        public readonly missingKeys?: readonly string[],
    ) {
        super(
            missingKeys
                ? `Keys missing in .env.${env}.example: ${missingKeys.join(", ")}`
                : `Example file not found for env "${env}"`,
        );
        this.name = this.constructor.name;
    }
}

export class SsmError extends Error {
    constructor(
        public readonly parameters: readonly string[],
        public readonly reason: "invalid" | "not_found",
    ) {
        super(
            reason === "invalid"
                ? `Invalid SSM parameters: ${parameters.join(", ")}`
                : `SSM parameters not found: ${parameters.join(", ")}`,
        );
        this.name = this.constructor.name;
    }
}

export class ValidationError extends Error {
    constructor(
        public readonly env: string,
        public readonly issues: readonly { path: string; message: string }[],
    ) {
        const detail = issues.map((i) => `  ${i.path}: ${i.message}`).join("\n");
        super(`Validation failed for env "${env}":\n${detail}`);
        this.name = this.constructor.name;
    }
}
