---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` refuses to run as root when the project's directory or its `.env` belongs to another user, since the owner could not read the new `.env`. For any user, it also refuses a `.env` that is a directory. Both checks come before the config loads and before any SSM request.
