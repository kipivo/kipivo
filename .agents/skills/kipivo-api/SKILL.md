---
name: kipivo-api
description: Develop or debug Kipivo's Nitro and Hono API, oRPC contracts, Better Auth sessions, and PostgreSQL migrations. Use for server startup, authentication failures, schema changes, and API integration tests.
---

# Kipivo API

## Match guidance to the installed versions

- Consult [oRPC v2](../orpc/SKILL.md) for transport and [oRPC contracts](../orpc-contract/SKILL.md) for typed routes. Keep the three oRPC packages on the same prerelease.
- For account changes, compare the installed Better Auth version with its [integration guidance](https://github.com/better-auth/skills/blob/main/better-auth/best-practices/SKILL.md), [email and password guidance](https://github.com/better-auth/skills/blob/main/better-auth/emailAndPassword/SKILL.md), and [security guidance](https://github.com/better-auth/skills/blob/main/security/SKILL.md). Use the project's Drizzle migration workflow for schema updates.

## Trace the request

- Start the standalone service with `pnpm dev:api`. Use `pnpm dev:web` for both processes when the issue involves browser cookies or the same-origin proxy. Check `GET /api/health` before debugging a procedure.
- Inspect the [Nitro configuration](../../../apps/api/vite.config.ts), [request handler](../../../apps/api/src/app.ts), and [database lifecycle](../../../apps/api/src/database.ts). Keep one client per service lifetime and close it on shutdown. Validate server variables through `@voidmix/env`.
- Define oRPC inputs and outputs in [the public contract](../../../packages/contract/src/api.ts). Implement them in [the router](../../../apps/api/src/rpc.ts), then update typed callers. Check the installed oRPC version before adopting an example. The client, contract, and server use the same v2 prerelease.
- Delegate `/api/auth/*` to Better Auth. Read the session through `@kipivo/auth/server` using the original request headers. Return only the fields the client needs. Forward each renewed or expired session cookie independently.
- For a failed browser POST, compare its origin with `BETTER_AUTH_URL`, including the scheme, hostname, and port. Follow the web proxy through to Hono. Keep both the origin check and Better Auth's CSRF protections enabled.
- For per-client rate limits, check the [trusted peers](../../../docs/database.md#client-addresses-and-rate-limits) on both hops. Preserve the connection address for every untrusted sender and keep the `@kipivo/auth/proxy` entry on the server.

## Verify persistence and authentication

1. For [schema](../../../packages/db/src/schema.ts) changes, check auth field mappings, uniqueness, indexes, and foreign keys. Run `pnpm db:generate --name <change>` only when the database shape changes. Review the SQL and snapshot under `packages/db/drizzle` together.
2. Run `pnpm db:check` and `pnpm --filter api test`. The [API integration tests](../../../apps/api/src/app.test.ts) use a fresh PGlite database. Cover signed-out access, a valid session, a rejected origin, and reuse of a revoked session. Use temporary credentials and keep cookies and full responses out of test output.
3. For a fresh local Docker setup, `pnpm db:setup` prepares the worktree's PostgreSQL instance and runs migrations. Use `pnpm db:up` and `pnpm db:down` to start and stop it. For a separate PostgreSQL test, set `DATABASE_URL` to a dedicated disposable database before running `pnpm db:migrate`. Verify a second run has no pending work. Avoid inheriting a developer's database from `.env`.
4. After changes to the Nitro entry point, run `pnpm build:api` and check `pnpm start:api` with explicit runtime configuration. Production startup must fail safely when required settings are missing.
