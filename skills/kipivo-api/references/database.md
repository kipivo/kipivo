# Schema changes and disposable databases

1. For [schema](../../../packages/db/src/schema.ts) changes, check auth field mappings, uniqueness, indexes, and foreign keys. Run `bun run db:generate -- --name <change>` only when the database shape changes. Review the SQL and snapshot under `packages/db/drizzle` together.
2. Run `bun run db:check` and `bun run --filter api test`. The [API integration tests](../../../apps/api/src/app.test.ts) use a fresh PGlite database.
3. For a fresh local Docker setup, `bun run db:setup` prepares the worktree's PostgreSQL instance and runs migrations. Use `bun run db:up` and `bun run db:down` to start and stop it. For a separate PostgreSQL test, set `DATABASE_URL` to a dedicated disposable database before running `bun run db:migrate`. Verify a second run has no pending work. Avoid inheriting a developer's database from `.env`.

See the [database guide](../../../docs/services/database-and-api.md) for local PostgreSQL and in-memory setup. Apply changes only to the explicitly selected database.
