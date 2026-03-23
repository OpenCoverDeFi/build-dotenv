# @OpenCoverDeFi/build-dotenv

Zod-validated `.env` builder that resolves AWS SSM parameters. Reads `.env.example` files, fetches secrets from Parameter Store, validates everything against a Zod schema, and writes the final `.env`.

## Install

```sh
pnpm add @OpenCoverDeFi/build-dotenv zod
```

## Quick start

### 1. Define your config

Create `env.config.mjs` in your project root:

```js
import { execSync } from "node:child_process";
import { defineEnvSchema } from "@OpenCoverDeFi/build-dotenv";
import { z } from "zod";

export default defineEnvSchema({
  product: "myapp",
  envs: {
    dev: {
      schema: z.object({
        DATABASE_URL: z.string().url(),
        API_KEY: z.string(),
        PORT: z.coerce.number(),
        POSTGRES_UID: z.string(),
        POSTGRES_GID: z.string(),
      }),
      derived: {
        POSTGRES_UID: execSync("id -u").toString().trim(),
        POSTGRES_GID: execSync("id -g").toString().trim(),
      },
    },
  },
});
```

`product` must be lowercase alphanumeric. Each environment gets its own Zod schema.

`derived` are optional runtime key-value pairs that get merged into the final `.env`. They don't need to appear in the example file — useful for values resolved dynamically (e.g. host UIDs, computed database names).

### 2. Create an example file

`.env.dev.example`:

```
DATABASE_URL=ssm:db-url-dev
API_KEY=ssm:api-key-dev
PORT=3000
```

Values prefixed with `ssm:` are resolved from AWS SSM Parameter Store. Plain values are kept as-is.

Shell variable references like `${VAR}` are preserved as-is in the output `.env` — they expand when the file is sourced. This is useful for computed values like connection strings:

```
POSTGRES_HOST=host.docker.internal
POSTGRES_DB=mydb
POSTGRES_USER=x
POSTGRES_PWD=test
POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}
```

Output entries are sorted alphabetically, so dependencies (e.g. `POSTGRES_HOST`) always appear before references (e.g. `POSTGRES_URL`).

The tool looks for `.env.{env}.example` first, then falls back to `.env.example`.

### 3. Run

```sh
build-dotenv [env]
```

Pass the environment as a CLI argument, or set `NODE_ENV`. Defaults to `dev`.

```sh
build-dotenv staging    # uses "staging"
NODE_ENV=prod build-dotenv  # uses "prod"
build-dotenv            # uses "dev"
```

This will:

1. Parse `.env.dev.example` and classify entries (file values, SSM refs, derived values)
2. Fetch SSM parameters (`myapp-db-url-dev`, `myapp-api-key-dev`) from AWS
3. Validate that all required schema keys are present
4. Validate the merged result against the Zod schema
5. Add `PRODUCT` (set to the config's `product` value)
6. Sort all entries alphabetically and write `.env`

## SSM parameter naming

SSM parameter names are constructed as `{product}-{paramName}`:

| Example file value | SSM parameter name  |
| ------------------ | ------------------- |
| `ssm:db-url-dev`   | `myapp-db-url-dev`  |
| `ssm:api-key-dev`  | `myapp-api-key-dev` |

AWS credentials follow the default credential chain. Set `AWS_PROFILE` to select a profile.

## API

### `defineEnvSchema(config: EnvConfig): ResolvedConfig`

Validates and returns a frozen config object.

```ts
type EnvConfig = {
  product: string;
  envs: Record<
    string,
    {
      schema: ZodObject;
      derived?: Record<string, string>;
    }
  >;
};
```

### `buildDotenv(config: ResolvedConfig, env: string, dir: string): Promise<void>`

Resolves and writes the `.env` file for the given environment and directory.

## Scripts

```sh
pnpm build          # compile TypeScript
pnpm test           # run tests
pnpm test:coverage  # run tests with coverage
pnpm typecheck      # type-check without emitting
pnpm lint           # eslint + prettier check
pnpm format         # auto-fix lint + formatting
```

## Requirements

- Node >= 22
- pnpm >= 10.28.2
- `zod` ^4.0.0 (peer dependency)
