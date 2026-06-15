# @OpenCoverDeFi/build-dotenv

Zod-validated `.env` builder that resolves AWS SSM parameters. Reads `.env` template files, fetches secrets from Parameter Store, validates everything against a Zod schema, and writes the final `.env`.

## Install

```sh
pnpm add -D @OpenCoverDeFi/build-dotenv zod
```

Install it as a dev dependency because `build-dotenv` is a build/setup CLI. If a package runs it after installing
production dependencies only, install it as a normal dependency instead.

## How to use

Use this package as a project-local `.env` generator. A consuming package should install it, define an `env.config.mjs` file at the package root (its default export wrapped in `defineConfig`), keep checked-in `.env.example` or `.env.*.example` files, and run the `build-dotenv` CLI before starting or deploying the service.

Add a script in the consuming package:

```json
{
  "scripts": {
    "build-dotenv": "build-dotenv"
  }
}
```

Then run:

```sh
pnpm build-dotenv dev
pnpm build-dotenv staging
```

The CLI reads `env.config.mjs`, loads one env template file, resolves `ssm:` values from AWS SSM, validates the final values with the configured Zod schema, adds `PRODUCT`, and writes `.env`.

## Quick start

### 1. Define your config

For a package with one env shape, create `env.config.mjs` in your project root:

```js
import { z } from 'zod';
import { defineConfig } from '@OpenCoverDeFi/build-dotenv';

// `build-dotenv` imports this file, so loading it runs validation: defineConfig
// validates the config and throws on errors before any template is read.
export default defineConfig({
  product: 'myapp',
  schema: z.object({
    DATABASE_URL: z.string().url(),
    API_KEY: z.string(),
    PORT: z.coerce.number(),
  }),
});
```

For a package with named envs, use `envs`:

```js
import { execSync } from 'node:child_process';
import { z } from 'zod';
import { defineConfig } from '@OpenCoverDeFi/build-dotenv';

export default defineConfig({
  product: 'myapp',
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
        POSTGRES_UID: execSync('id -u').toString().trim(),
        POSTGRES_GID: execSync('id -g').toString().trim(),
      },
    },
  },
});
```

`product` must be lowercase alphanumeric. Use either top-level `schema`/`derived` or `envs`, not both.

`derived` are optional runtime key-value pairs that get merged into the final `.env`. They don't need to appear in the env template file — useful for values resolved dynamically (e.g. host UIDs, computed database names).

### 2. Create an env template file

`.env.dev.example`:

```
DATABASE_URL=ssm:db-url-dev
API_KEY=ssm:api-key-dev
PORT=3000
```

Values prefixed with `ssm:` are resolved from AWS SSM Parameter Store. Plain values are kept as-is.
SSM parameter names are prefixed with the configured product when they are fetched from AWS. For example,
`ssm:api-key-dev` with `product: "myapp"` reads `myapp-api-key-dev`.

Shell variable references like `${VAR}` are preserved as-is in the output `.env` — they expand when the file is sourced. This is useful for computed values like connection strings:

```
POSTGRES_HOST=host.docker.internal
POSTGRES_DB=mydb
POSTGRES_USER=x
POSTGRES_PWD=test
POSTGRES_URL=postgres://${POSTGRES_USER}:${POSTGRES_PWD}@${POSTGRES_HOST}/${POSTGRES_DB}
```

Output is sorted alphabetically, with `derived` values written last so they can reference any earlier variable when the file is sourced. This keeps dependencies (e.g. `POSTGRES_HOST`) before references (e.g. `POSTGRES_URL`).

With a single-env config, the tool reads `.env.example`. With a named-env config, the tool reads `.env.{env}.example`.

### 3. Run

Installing this package adds the `build-dotenv` binary to the consuming project's `node_modules/.bin`. That makes it available from package scripts and through `pnpm exec`.

```sh
build-dotenv [env]
```

Pass the environment as a CLI argument. For named-env configs, omitting the argument falls back to `dev` and logs a warning.

```sh
build-dotenv staging    # uses "staging"
build-dotenv            # uses "dev" with a warning
```

or if you prefer through pnpm

```sh
pnpm build-dotenv staging    # uses "staging"
pnpm build-dotenv            # uses "dev" with a warning
```

For single-env configs, run `build-dotenv` without an env argument. If an env argument is provided, the tool warns that
the config has no named environments and still reads `.env.example`.

This will:

1. Load the selected env template file and group values by source (file, SSM, derived)
2. Resolve SSM parameters (`myapp-db-url-dev`, `myapp-api-key-dev`) from AWS
3. Validate all required schema keys are present and pass the Zod schema
4. Add `PRODUCT` (set to the config's `product` value)
5. Sort alphabetically (with `derived` values written last) and write `.env`

## SSM parameter naming

SSM parameter names are constructed as `{product}-{paramName}`:

| Template file value | SSM parameter name  |
| ------------------- | ------------------- |
| `ssm:db-url-dev`    | `myapp-db-url-dev`  |
| `ssm:api-key-dev`   | `myapp-api-key-dev` |

AWS credentials follow the default credential chain. Set `AWS_PROFILE` to select a profile.

When `AWS_PROFILE` is set, it is checked against the config to guard against pointing at the wrong account:

- It **should** start with `{product}-` (e.g. `myapp-`).
- It **should** end with `-{env}` (e.g. `-dev`).

Profile mismatches log warnings instead of failing the build, since profile names are conventions and AWS credentials
can also come from the default credential chain.

If `AWS_PROFILE` is unset, validation is skipped and the default credential chain is used as-is.

## Future env loading direction

This package currently builds `.env` from one selected env template file. With a named env, it reads `.env.{env}.example`.
With a single-env config, it reads `.env.example`.

Longer term, we may want runtime env loading closer to the Next.js model. Next.js treats `.env` as the lowest-priority
default file and then overlays more specific files. For `NODE_ENV=production`, the effective lookup order is:

1. `process.env`
2. `.env.production.local`
3. `.env.local`
4. `.env.production`
5. `.env`

That means `.env` does not override production settings. It only fills in values that were not found in higher-priority
sources.

Moving in that direction would be a separate feature from the current `build-dotenv` generator. It would likely need an
exported helper such as `readEnv`, so consuming packages can opt into Next-like precedence without changing the current
one-schema-file-to-`.env` generation behavior in one step.

## Output file permissions

The generated `.env` is written with `0600` permissions (owner read/write only), since it can contain resolved secrets
and the tool needs to overwrite it on later runs. This is enforced explicitly, so the mode is applied even when an
existing `.env` is overwritten.

## Versioning and Publishing

This package uses [Changesets](https://github.com/changesets/changesets) to manage versioning and publishing.

### Adding a changeset

When making changes that should trigger a new release, add a changeset to your PR:

```bash
pnpm changeset
```

This will prompt you to:

1. Select the type of version bump (patch, minor, or major)
2. Provide a summary of the changes

The changeset file will be created in the `.changeset/` directory and should be committed with your PR.

### GitHub Packages auth

The repository `.npmrc` sets the publishing token for GitHub Packages. Without it, local publishes fail if GitHub Packages authentication is not already configured.

### Alpha releases

To publish a prerelease for testing before a full release:

1. Enter prerelease mode:

   ```bash
   pnpm changeset pre enter alpha
   ```

Repeat steps 2–3 for each alpha iteration:

2. Apply versioning (creates prerelease versions like `1.2.0-alpha.0`):

   ```bash
   pnpm changeset version
   ```

3. Publish:

   ```bash
   rm -rf dist && pnpm build
   pnpm changeset publish
   ```

4. Exit prerelease mode and commit:

   ```bash
   pnpm changeset pre exit && rm -f .changeset/pre.json
   git checkout -- CHANGELOG.md || true
   git add . && git commit -m "release: alpha prerelease"
   ```

### Release process

When PRs with changesets are merged to `main`:

1. The release workflow automatically creates a "Version Packages" PR that aggregates all pending changesets
2. When this PR is merged, the package is automatically published to the registry

> [!NOTE]
> For GitHub Actions in other repositories to access this package using the default `GITHUB_TOKEN` secret, the package visibility must be set to _Internal_. This is because `GITHUB_TOKEN` is scoped to the repository running the workflow. This has already been configured for this package, but the same setting must be applied to any new packages published from this repository.
