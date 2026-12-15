---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` no longer waits forever for an SSM that does not answer. An SSM request that gets no answer in 10 seconds, or whose answer stops for 10 seconds, is tried again, for up to three attempts. Then the build stops with `SSM did not answer`, exits with 1 and keeps the old `.env`. A deploy can call `pnpm build-dotenv` without a `timeout` around it.
