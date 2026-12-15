---
'@OpenCoverDeFi/build-dotenv': minor
---

`build-dotenv --check` builds the `.env` of every environment in the config and of every `.env.<name>.example`, with each SSM parameter's name as its value, so it needs no AWS, and writes nothing. It fails where the build would fail, such as on a template that does not match its schema or whose environment is not in the config, so CI can catch a broken template before a deploy does. It cannot tell whether an SSM parameter exists.
