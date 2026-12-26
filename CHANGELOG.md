# @OpenCoverDeFi/build-dotenv

## 0.3.0

### Minor Changes

- [`2d60929`](https://github.com/OpenCoverDeFi/build-dotenv/commit/2d609290c56279f10bce0bd2f068990acfae8ff8) Thanks [@yuryoparin](https://github.com/yuryoparin)! - Prepare `build-dotenv` for public release on npmjs and generalize `pnpmAuth({ scope, registry, tokenVar })` so private registry scopes, URLs, and token variable names are configurable rather than hardcoded.

## 0.2.1

### Patch Changes

- [#15](https://github.com/OpenCoverDeFi/build-dotenv/pull/15) [`a1b0b3a`](https://github.com/OpenCoverDeFi/build-dotenv/commit/a1b0b3ac161686fbcb701b033b102343120e667a) Thanks [@yuryoparin](https://github.com/yuryoparin)! - README corrections:

  - With named environments, even one, `--check-templates` refuses a template whose environment is not in the config.
  - An `ssm:` name is ASCII letters, digits, `_`, `.` and `-`.
  - A config without named environments ignores the environment name. A config with one named environment does not.

## 0.2.0

### Minor Changes

- [#13](https://github.com/OpenCoverDeFi/build-dotenv/pull/13) [`7202e28`](https://github.com/OpenCoverDeFi/build-dotenv/commit/7202e28d326d2f68548b58f59669337298c4ca2e) Thanks [@yuryoparin](https://github.com/yuryoparin)! - `build-dotenv --check-templates` checks every environment's template against its schema, without fetching secrets or writing `.env`. Run it in CI to catch a template that the build would refuse. Each SSM parameter's name stands in for its value, so the check does not cover the secrets themselves.

  The build now also refuses an `ssm:` name with characters other than letters, digits, `_`, `.` and `-`, before it asks SSM.

## 0.1.2

### Patch Changes

- [#11](https://github.com/OpenCoverDeFi/build-dotenv/pull/11) [`b0f6d10`](https://github.com/OpenCoverDeFi/build-dotenv/commit/b0f6d10698cf9a44a2d069bc85dd002295c580e6) Thanks [@yuryoparin](https://github.com/yuryoparin)! - `build-dotenv` no longer waits forever for an SSM that does not answer. An SSM request that gets no answer in 10 seconds, or whose answer stalls, is tried again, for up to three attempts. Then the build stops with `Could not fetch the SSM parameters`, exits with 1 and keeps the old `.env`. A deploy can call `pnpm build-dotenv` without a `timeout` around it.

## 0.1.1

### Patch Changes

- [#9](https://github.com/OpenCoverDeFi/build-dotenv/pull/9) [`c3e8bda`](https://github.com/OpenCoverDeFi/build-dotenv/commit/c3e8bdaede4a9dce42df0d6ab804003f735a616a) Thanks [@yuryoparin](https://github.com/yuryoparin)! - `build-dotenv` refuses to run as root when the project's directory or its `.env` belongs to another user, since the owner could not read the new `.env`. For any user, it also refuses a `.env` that is a directory. Both checks come before the config loads and before any SSM request.

## 0.1.0

### Minor Changes

- [#1](https://github.com/OpenCoverDeFi/build-dotenv/pull/1) [`66ef8f3`](https://github.com/OpenCoverDeFi/build-dotenv/commit/66ef8f383cc09926c66aaa1980ffce3f2f9333f6) Thanks [@eniko1556](https://github.com/eniko1556)! - First release. `build-dotenv` builds a `.env` file from a checked-in template, fetches its secrets from AWS SSM, checks the result against a Zod schema and writes it for its owner only.

  Built by [@eniko1556](https://github.com/eniko1556) and [@yuryoparin](https://github.com/yuryoparin).
