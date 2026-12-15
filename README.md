# build-dotenv

Builds a `.env` file from a checked-in template. It fetches the secrets from AWS SSM, checks the result against a [Zod](https://zod.dev) schema and writes it.

## Install

The package is in OpenCover's private GitHub registry, so the project's `.npmrc` needs this line, and pnpm needs a token that can read packages:

```ini
@OpenCoverDeFi:registry=https://npm.pkg.github.com
```

```sh
pnpm add -D @OpenCoverDeFi/build-dotenv zod
```

## Configure

Put an `env.config.mjs` in the project's root. With one environment, the template is `.env.example`:

```js
import { defineConfig, pnpmAuth } from '@OpenCoverDeFi/build-dotenv';
import { z } from 'zod';

export default defineConfig({
  product: 'tx',
  schema: z.object({
    POSTGRES_URL: z.string().min(1),
    ALCHEMY_API_KEY: z.string().min(1),
  }),
  derived: pnpmAuth,
});
```

With several, each has its own schema and its own template, here `.env.dev.example` and `.env.prod.example`:

```js
import { defineConfig, pnpmAuth } from '@OpenCoverDeFi/build-dotenv';
import { z } from 'zod';

const schema = z.object({ POSTGRES_PWD: z.string().min(1) });

const derived = (variables) => ({
  POSTGRES_UID: String(process.getuid()),
  POSTGRES_GID: String(process.getgid()),
  ...pnpmAuth(variables),
});

export default defineConfig({
  product: 'tx',
  environments: {
    dev: { schema, derived },
    prod: { schema: schema.extend({ BLUE_TARGET_GROUP: z.string().min(1) }), derived },
  },
});
```

- `product` is lowercase letters and digits. It starts the name of every SSM parameter.
- `schema` says what the final values must be. It only checks: defaults and conversions do not change what is written. Variables it does not list are written too, unless it is a `z.strictObject`, which refuses them.
- `derived` is optional. It gets the final values so far, `PRODUCT` included, and returns more variables, all strings. It may be async.
- `pnpmAuth` returns `PNPM_CONFIG__AUTH`, with which pnpm installs our private packages. It uses the template's `GITHUB_TOKEN`, or the shell's when that is missing or blank. Without either it adds nothing.

## Write a template

```sh
GITHUB_TOKEN=ssm:github-token
ALCHEMY_API_KEY=ssm:alchemy-api-key
POSTGRES_USER=x
POSTGRES_URL="postgres://${POSTGRES_USER}@postgres/insurance"
```

A value that starts with `ssm:` is the name of a secret: with the product `tx`, `ssm:github-token` is the SSM parameter `tx-github-token`. Everything else is written as it is. Every value is on one line.

## Run

```sh
pnpm build-dotenv       # dev, or the only environment
pnpm build-dotenv prod
```

It prints the template it used, e.g. `.env created from .env.prod.example`. A config with one environment ignores the name. The AWS region and credentials come from the usual places, such as `AWS_PROFILE`.

An SSM request that gets no answer in 10 seconds, or whose answer stalls, is tried again, for up to three attempts. Then the build stops with `Could not fetch the SSM parameters`, so a hung SSM cannot hold a deploy.

Run it as the owner of the project's directory. As root, it refuses before it loads the config or fetches anything when the directory or its `.env` belongs to another user: the new `.env` would be root's, and the owner could not read it. For any user, it also refuses a `.env` that is a directory.

The new `.env`:

- has the template's variables in the template's order, then `PRODUCT`, then the derived ones. Setting a variable twice is an error, and so is a name that bash cannot use, such as `FOO-BAR`.
- has every value in single quotes, so bash, Docker Compose and dotenv read it literally. `${POSTGRES_USER}` above stays as it is; only a reader such as dotenv-expand fills it in. A value that contains a single quote, a carriage return or a NUL, or ends in a backslash, is an error, as the three read it differently.
- can be read by its owner only and written by nobody (`0400`). To change it, build it again.

Put `.env`, `.env.*` and `!.env*.example` in the project's `.gitignore`, as a build that is killed can leave its secrets in a `.env.<uuid>` file.

If anything fails, the old `.env` stays. When `derived` or the schema throws, the error shows the place in `env.config.mjs` but not the message, which may quote a secret. Throw a `BuildDotenvError` to have your own message shown, and keep values out of it.

## Check the templates

```sh
pnpm build-dotenv --check-templates
```

It checks every environment's template against its schema, without fetching secrets or writing `.env`, and prints the templates it checked, e.g. `Checked .env.dev.example, .env.prod.example`. It goes through the same build as above, so a template that the build would refuse fails, such as one that does not match its schema or whose environment is not in the config. With named environments, each `.env.<name>.example` counts as an environment too. Run it in CI.

Each secret's `ssm:` name stands in for its value: `ssm:github-token` becomes `tx-github-token`. So the check covers the template's variables, not whether SSM has a secret or what its real value is. A schema or `derived` that depends on the form of a secret sees that name instead: `z.url()` fails the check, while a pattern that the name happens to match passes it.

## Develop and release

The build starts in `src/build.ts`. Before you push, run `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm knip` and `pnpm build`. Tests use a fake SSM and never reach AWS.

Add a changeset to a pull request that users of the package will notice, with `pnpm changeset`. Once it is merged, a "Version Packages" pull request opens, and merging that one publishes the package.
