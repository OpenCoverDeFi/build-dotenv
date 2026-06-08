---
'@OpenCoverDeFi/build-dotenv': patch
---

Zod-validated `.env` builder that resolves AWS SSM parameters. It reads `.env.example` files, fetches Parameter Store secrets, validates the final values against a Zod schema, and writes the generated `.env`.
