# AGENTS.md

`@OpenCoverDeFi/build-dotenv` is a command-line tool and a small library in TypeScript. It reads a checked-in template,
fetches its `ssm:` values from AWS SSM, checks the result against the project's Zod schema and writes a private `.env`.
The [README](README.md) describes what it does for its users.

## Commands

Use the Node.js version in `.nvmrc` and the pnpm version in `package.json`.

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm knip
pnpm build
```

Run all of them before handing off a change; CI does too.

## Layout

- `src/cli.ts`: the command. The only file that prints.
- `src/build.ts`: the whole build, step by step. Start here.
- `src/config.ts`: checks and loads `env.config.mjs`, and picks the environment.
- `src/template.ts`: reads the template and fetches its secrets.
- `src/pnpm-auth.ts`: `pnpmAuth`, for a config's `derived`.
- `src/dotenv.ts`: writes `.env`.
- `src/errors.ts`: `BuildDotenvError`, whose message is printed as it is.
- `src/index.ts`: what the package exports.
- `src/types.ts`: the words the code uses: config, environment, template, variables.
- `tests/fixtures.ts`: a temporary project, a fake SSM and a way to run the command.

## Conventions

- Relative imports in `src` end in `.js`, as Node.js needs them. Tests import the source through `@/`.
- Throw `BuildDotenvError` for a mistake in the config, the template or the values. Let other errors through unchanged,
  except one thrown by the config's `derived` or schema: show its kind and place, and hide its message.
- An error names the variable, never its value. Never print a secret, a token or the content of a `.env`.
- Never let a secret reach a file that others can read, not even for a moment.
- Test what the command does, with `runCli`. Show that a bug's test fails without the fix.
- Tests never reach AWS. Do not contact it, publish or commit unless asked.
- Update the README when behaviour changes, and add a changeset when users of the package will notice.
- Changesets writes `CHANGELOG.md` and the version. Do not edit them.
