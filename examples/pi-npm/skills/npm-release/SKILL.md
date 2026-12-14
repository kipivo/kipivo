---
name: npm-release
description: Check the latest public npm release and cite the registry.
---

Use npm_latest only for a public package explicitly named by the user. Report the version, license when available, and the registry URL. Never infer a package name from private workspace files. If the lookup fails or is declined, say that the release could not be verified.
