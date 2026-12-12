# AGENTS.md

## Project overview

`@OpenCoverDeFi/build-dotenv` is a TypeScript ESM package and CLI. It reads checked-in dotenv templates, resolves
`ssm:` values from AWS Systems Manager Parameter Store, validates the resulting values with a consumer-provided Zod
schema, and writes a protected `.env` file.

## Toolchain

- Use Node.js 22 or later; the repository version is recorded in `.nvmrc`.
- Use pnpm 11. The exact package-manager version is pinned in `package.json`.
- Install dependencies with `pnpm install`.
- Do not use npm or yarn, and do not create another lockfile.
- This package uses native ESM (`"type": "module"`) and NodeNext module resolution. Relative TypeScript imports use
  `.js` extensions so compiled output resolves correctly.

## Repository layout

- `src/cli.ts`: Commander CLI entry point.
- `src/config.ts`: configuration loading, validation, and template parsing.
- `src/env.ts`: environment selection, schema validation, and `.env` output.
- `src/ssm.ts`: batched AWS SSM resolution.
- `src/types.ts`: shared domain types.
- `tests/*.test.ts`: Vitest unit and integration-style tests.
- `README.md`: public package behavior and consumer examples.
- `.changeset/`: release notes and package versioning metadata.

## Common commands

Run these from the repository root:

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm test:coverage
pnpm knip
```

Before handing off a change, run at least `pnpm test`, `pnpm typecheck`, and `pnpm lint`. Run `pnpm build` for changes
that affect package exports, declaration generation, or the CLI. The pre-commit hook also runs type checking, Knip, and
lint-staged; the pre-push hook runs the test suite.

## Code conventions

- Follow the repository ESLint and Prettier configuration; do not restyle unrelated code.
- Use four spaces in TypeScript and JavaScript, single quotes, semicolons, and trailing commas where supported.
- Keep lines within 120 characters where practical.
- Prefer explicit domain types from `src/types.ts` over broad objects or unchecked casts.
- Keep modules focused on their current responsibilities and preserve the distinction between plain, SSM-derived,
  runtime-derived, and product environment values.
- Throw `BuildDotenvError` for expected user/configuration failures. Let unexpected system or programming errors retain
  their original identity when possible.
- Use the shared logger for user-facing CLI messages; avoid direct console output.
- Preserve deterministic output ordering and restrictive `.env` permissions.
- Never log resolved secret values, AWS credentials, tokens, or generated `.env` contents.

## Testing guidance

- Add or update Vitest coverage for every behavior change and bug fix.
- Place tests in the corresponding `tests/*.test.ts` file and use the `@/` alias for source imports when appropriate.
- Mock AWS SSM calls; unit tests must not depend on live AWS credentials, accounts, or network access.
- Use temporary directories for filesystem behavior and always restore `process.cwd()`, environment variables, mocks,
  permissions, and generated files during cleanup.
- Test externally visible behavior: config errors, selected environment, SSM parameter names and batching, validation,
  output content/order, and file permissions.
- For a regression fix, first demonstrate that the new test fails without the fix, then verify it passes with the fix.

## Documentation and releases

- Update `README.md` when CLI usage, configuration shape, template semantics, AWS behavior, output format, or supported
  versions change.
- Add a Changeset for user-visible changes that should be released. Do not add one for internal-only documentation or
  test changes unless requested.
- Do not edit `CHANGELOG.md` or the package version directly; Changesets owns release versioning.

## Working-tree safety

- Treat existing uncommitted changes as user-owned. Inspect them before editing overlapping files and do not discard,
  reset, or reformat unrelated work.
- Keep changes scoped to the task. Do not commit, publish, or contact live AWS services unless explicitly requested.
