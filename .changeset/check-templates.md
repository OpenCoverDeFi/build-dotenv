---
'@OpenCoverDeFi/build-dotenv': minor
---

`build-dotenv --check` builds every environment's `.env`, or the named one's, with each SSM parameter's name as its value, so it needs no AWS, and writes nothing. It fails where the build would fail, such as on a template that does not match its schema, so CI can catch a broken template before a deploy does.
