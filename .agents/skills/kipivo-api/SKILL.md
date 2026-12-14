---
name: kipivo-api
description: Develop or debug Kipivo Next's Bun HTTP endpoints, Better Auth registration, sign-in and sessions, Voidmix Drizzle integration, PostgreSQL schemas, migrations, and integration tests. Use when changing the server or the authentication client boundary.
---

# Kipivo Next API development

Paths are relative to the repository root. Run `bun run agent:check api` during development. To reproduce a request in the API tests alone, run `bun run test:api`.

## Requests and sessions

- Configure Nitro through `nitro/vite` in `apps/api/vite.config.ts`. The Bun server entry is `apps/api/src/index.ts`. The plugin in `apps/api/src/database.ts` closes the database on shutdown. After changing the entry point or plugins, check `GET /api/health` with a test database in both development (`bun run dev:api`) and production (`bun run build:api` then `bun run start:api`).
- Define Hono routes in `apps/api/src/app.ts` and oRPC procedures under `/api/rpc` in `apps/api/src/rpc.ts`. Exercise the handler returned by `createApi` directly in tests, including through the typed oRPC client.
- Keep authentication policy and the Drizzle adapter in `packages/auth/src/server.ts`. Delegate `/api/auth/*` to Better Auth. Verify sessions through Better Auth's server API using the request headers. Never trust a user ID supplied in the request body. Browser code uses `@kipivo/auth/client`.
- For new authenticated endpoints, cover signed-out requests, valid sessions, and cookie reuse after sign-out in `apps/api/src/app.test.ts`. For writes, verify that the server rejects untrusted origins and leaves data and sessions unchanged. Keep explicit origin checks enabled. Use random test credentials and keep full responses and cookies out of logs.
- For local access problems, compare the scheme, host, and port in `BETTER_AUTH_URL` with the request origin. The browser preview, MyGo custom scheme, and API have different origins. Keep CSRF protection enabled and avoid wildcard origin policies when troubleshooting sign-in.

## Schema and migrations

1. When changing `packages/db/src/schema.ts`, check adapter fields, indexes, foreign keys, and deletion behavior. Determine whether the change affects the schema or only authentication configuration before generating a migration.
2. Run `bun run db:generate --name <name>`. Review the new SQL and snapshot under `packages/db/drizzle`, especially inferred drops and renames. Check the migration history with `bun run db:check`, then run the API tests to apply the migrations to an empty PGlite database.
3. For PostgreSQL-specific behavior, follow the `postgres` job in `.github/workflows/ci.yml`. Apply migrations twice to a dedicated, disposable `kipivo_test` database. Set `DATABASE_URL` for migrations only after explicitly identifying that test database. Pass the same connection string separately as `TEST_DATABASE_URL` to the test command. Tests use an in-memory database when no test URL is set.
