---
'@OpenCoverDeFi/build-dotenv': patch
---

`build-dotenv` refuses to run as root, including through a setuid wrapper, when the project's directory or its `.env` belongs to another user, or `.env` is a symlink, since the owner could not read the new `.env`. For any user, it also refuses a `.env` that is a directory or a symlink to one. These checks come before the config loads and before any SSM request, and run again just before `.env` is replaced.
