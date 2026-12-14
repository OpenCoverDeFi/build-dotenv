---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` no longer waits forever for an SSM that does not answer. An SSM request that has not started to answer in 10 seconds is tried again, for up to three attempts, and after 25 seconds in all, credential lookup included, the build stops with `Timed out fetching the SSM parameters`, exits with 1 and keeps the old `.env`. A deploy can call `pnpm build-dotenv` without a `timeout` around it.
