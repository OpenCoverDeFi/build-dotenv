---
'@OpenCoverDeFi/build-dotenv': patch
---

README corrections:

- With named environments, even one, `--check-templates` refuses a template whose environment is not in the config.
- An `ssm:` name is ASCII letters, digits, `_`, `.` and `-`.
- A config without named environments ignores the environment name. A config with one named environment does not.
