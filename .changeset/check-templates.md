---
'@OpenCoverDeFi/build-dotenv': minor
---

`build-dotenv --check-templates` checks every environment's template against its schema, without fetching secrets or writing `.env`. It goes through the same build as a deploy, so CI can catch a template that the deploy would refuse, such as one that does not match its schema or whose environment is not in the config. Each secret's `ssm:` name stands in for its value, so the check covers whether the template names each secret, not whether SSM has it or what its real value is.
