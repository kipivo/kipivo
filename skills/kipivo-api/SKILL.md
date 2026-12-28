---
name: kipivo-api
description: Develop or debug Kipivo's Nitro and Hono API, oRPC contracts, Better Auth sessions, and PostgreSQL migrations. Use for server startup, authentication failures, schema changes, and API integration tests.
---

# Kipivo API

## Trace the request

- Start the standalone service with `bun run dev:api`. Use `bun run dev:web` for both processes when the issue involves browser cookies or the same-origin proxy. Check `GET /api/health` before debugging a procedure.
- Inspect the [Nitro configuration](../../apps/api/vite.config.ts), [request handler](../../apps/api/src/app.ts), and [database lifecycle](../../apps/api/src/database.ts). Keep one client per service lifetime and close it on shutdown. Validate server variables through `@voidmix/env`.
- Define oRPC inputs and outputs in [the public contract](../../packages/contract/src/api.ts). Implement them in [the RPC server](../../packages/rpc/src/server.ts) and its procedure modules. Keep Hono routing and origin checks in the API app. Use [the typed RPC client](../../packages/rpc/src/client.ts) in callers and API tests.
- Consult [oRPC v2](../../.agents/skills/orpc/SKILL.md) for transport and [oRPC contracts](../../.agents/skills/orpc-contract/SKILL.md) for typed routes. Keep the oRPC packages on the same prerelease.
- For Better Auth, cookies, origin checks, trusted proxies and desktop device login, read [authentication](./references/auth.md).
- For Drizzle schemas, migrations and disposable PostgreSQL or PGlite tests, read [database changes](./references/database.md).

After changes to the Nitro entry point, run `bun run --filter api build` and check `bun run start:api` with explicit runtime configuration. Production startup must fail safely when required settings are missing. Follow the [verification matrix](../../AGENTS.md#verification) for affected consumers.
