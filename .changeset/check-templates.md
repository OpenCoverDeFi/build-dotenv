---
'@OpenCoverDeFi/build-dotenv': minor
---

`build-dotenv --check-templates` checks every environment's template against its schema, without fetching secrets or writing `.env`. Run it in CI to catch a template that the build would refuse. Each SSM parameter's name stands in for its value, so the check does not cover the secrets themselves.

The build now also refuses an `ssm:` name with characters other than letters, digits, `_`, `.` and `-`, before it asks SSM.
