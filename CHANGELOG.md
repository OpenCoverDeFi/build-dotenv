# @OpenCoverDeFi/build-dotenv

## 0.1.1

### Patch Changes

- [#9](https://github.com/OpenCoverDeFi/build-dotenv/pull/9) [`c3e8bda`](https://github.com/OpenCoverDeFi/build-dotenv/commit/c3e8bdaede4a9dce42df0d6ab804003f735a616a) Thanks [@yuryoparin](https://github.com/yuryoparin)! - `build-dotenv` refuses to run as root when the project's directory or its `.env` belongs to another user, since the owner could not read the new `.env`. For any user, it also refuses a `.env` that is a directory. Both checks come before the config loads and before any SSM request.

## 0.1.0

### Minor Changes

- [#1](https://github.com/OpenCoverDeFi/build-dotenv/pull/1) [`66ef8f3`](https://github.com/OpenCoverDeFi/build-dotenv/commit/66ef8f383cc09926c66aaa1980ffce3f2f9333f6) Thanks [@eniko1556](https://github.com/eniko1556)! - First release. `build-dotenv` builds a `.env` file from a checked-in template, fetches its secrets from AWS SSM, checks the result against a Zod schema and writes it for its owner only.

  Built by [@eniko1556](https://github.com/eniko1556) and [@yuryoparin](https://github.com/yuryoparin).
