# AGENTS.md

Instructions for AI coding agents and human contributors working on Kipivo.

## Branch & Evolution Policy

- Active development happens on the **`canary`** branch. Everything prior to merging into `main` is **pre-launch**.
- While on `canary`, do **not** write legacy migration shims or backwards-compatibility layers for `kipivo-legacy2` or historical schemas. Prefer clean declarative schema baselines and clean refactors.
- Never break architectural boundaries or protocol contracts; always run `pnpm check` before finishing a task.

## Architecture Boundaries (Non-Negotiable)

See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/adr/README.md](docs/adr/README.md).

1. **Single Authority**: Local Core (`packages/core` + `packages/storage` + `packages/daemon`) owns workspace business state in SQLite (`core.db`). Runner (`crates/runner`) never writes Core product tables.
2. **Pure Core Kernel**: `packages/core` may ONLY depend on `@kipivo/protocol`. All storage, Runner IPC, Harness (`pi`), secrets, transport, and clock access must go through `packages/core/src/ports/`.
3. **CLI Lazy Daemon**: Only `apps/cli/src/commands/serve.ts` (and `tests/integration`) may import `@kipivo/daemon`. No other CLI command or client app may import `daemon`, `core`, `storage`, or `db`.
4. **Web Portal Isolation**: `apps/web` is strictly for marketing/landing, auth/OAuth callbacks, and account device revocation. It must never import `features`, `client`, `link`, or `@kipivo/contract/core`.
5. **Cross-Language Protocol SSOT**: `@kipivo/protocol/runner` is the single source of truth for Core ↔ Runner messages. Any change must update Golden Fixtures in `packages/test-kit/fixtures/runner/` and Rust types in `crates/wire` so `pnpm check:protocol` and `pnpm check:rust` both pass.
6. **No Empty Placeholder Packages**: Only create packages/apps required by the current roadmap phase.
7. **Node 24 Built-in SQLite**: `packages/storage` uses Node 24's built-in `node:sqlite` (`DatabaseSync`, FTS5, `backup()`) with typed SQL repositories. Only BotStore may use `@voidmix/drizzle/sqlite/query` with `drizzle-orm/node-sqlite` on the existing connection and transaction manager. Keep the SQL baseline authoritative. No separate local client, migrations or native SQLite addons. Cloud `packages/db` uses PostgreSQL + Drizzle.
8. **Security Baselines**: Never bypass `PolicyEngine` or `Approval(digest)` gates in Harness/Skill adapters. Never log tokens, secrets, or full prompts/source files.

## Toolchain Commands

```bash
pnpm lint            # Oxlint
pnpm format:check    # Oxfmt check (use `pnpm format` to fix)
pnpm check:arch      # Dependency matrix & forbidden import enforcement
pnpm check:protocol  # TS protocol schemas vs Golden Fixtures & JSON Schema export
pnpm typecheck       # TypeScript checks via Turborepo
pnpm test            # Unit & contract tests via Turborepo
pnpm check:rust      # cargo fmt --check, clippy -D warnings, cargo test
pnpm check           # Full gate (all of the above)
```
