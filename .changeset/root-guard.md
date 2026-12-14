---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` refuses to run as root when the project's directory or its `.env` belongs to another user, or `.env` is a symlink, since the owner could not read the new `.env`. It also refuses a `.env` that is a directory. Both checks come before any SSM request.
