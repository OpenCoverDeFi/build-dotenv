---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` no longer waits forever for an SSM that does not answer. An SSM request without an answer in 10 seconds is tried again, and after 25 seconds the build stops with `SSM did not answer within 25 s`, exits with 1 and keeps the old `.env`. A deploy can call `pnpm build-dotenv` without a `timeout` around it.
