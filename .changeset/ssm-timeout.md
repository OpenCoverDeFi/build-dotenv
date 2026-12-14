---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` no longer waits forever for an SSM that does not answer. An SSM request that has not started to answer in 10 seconds is tried again, three times at most, and after 25 seconds in all the build stops with `SSM did not answer in time`, exits with 1 and keeps the old `.env`. A deploy can call `pnpm build-dotenv` without a `timeout` around it.
