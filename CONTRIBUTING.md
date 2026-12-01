# Contributing to Kipivo

Thank you for your interest in contributing to Kipivo! Before opening a pull request, please read [AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md) so your changes fit the repository's layering and security boundaries.

## Prerequisites

- [Bun](https://bun.sh) matching `packageManager` in `package.json`
- [rustup](https://rustup.rs) matching `rust-toolchain.toml`
- Docker Compose (for local PostgreSQL 17 and Redis 7)

## Local Setup

```sh
bun install --frozen-lockfile
bun run lefthook install
docker compose up -d --wait
bun run db:migrate
KIPIVO_DEV_LOGIN=1 bun run dev
```

## Development Rules

- **Commit messages** follow `type(scope): summary`, for example `fix(api): handle expired sessions`. Scope is optional, and `!` marks a breaking change. Allowed types are `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, and `test`. Lefthook checks the message when you commit and accepts Git's default merge, revert, and autosquash messages. To check a message file directly, run `bun run .lefthook/commit-msg/commitlint.ts <message-file>`.
- **Package layering**:
  - `packages/protocol`, `packages/client`, and `packages/i18n` must remain platform-agnostic (no Node, Bun, or DOM-only APIs).
  - `packages/ui` targets Web/Desktop only and must not import other `@kipivo/*` packages. Use `@kipivo/ui`'s `<Select>` or `<DropdownMenu>` instead of native HTML `<select>`.
  - `packages/blocks` accesses host capabilities via `HostProvider` and must never import Tauri, Expo, or React Native APIs.
  - `apps/mobile` must never import `@kipivo/ui`, `@kipivo/blocks`, or `motion`.
  - Public Web routes (`(marketing)`, `(docs)`, `(auth)`, `landing.tsx`) must never import `@kipivo/blocks` or `@kipivo/client`.
- **Database migrations**: After editing Drizzle schemas in `apps/api/src/db/schema/`, generate migrations with `bun --filter @kipivo/api db:generate`. Never hand-edit Drizzle snapshots.
- **Runner WebSocket protocol**: Any change to Runner WS messages must update `ARCHITECTURE.md` and `packages/protocol/fixtures/ws-messages.json` and pass both TypeScript (Zod) and Rust (`serde`) contract tests.
- **Run state machine**: All `runs` status transitions in `apps/api` must go through `transitionRun()`.
- **Tests**: Automated tests must never call real LLMs, real coding agents, or live external third-party APIs; always use local mocks and recorded fixtures. Never delete, skip, or weaken existing tests.
- **Bilingual copy**: User-facing strings belong in `packages/i18n/messages/en.json` and `packages/i18n/messages/zh.json`.

## Verification Before Opening a PR

Run the full quality gate locally (requires Docker Postgres + Redis running):

```sh
bun run check
bunx turbo run typecheck build
```

For end-to-end Web changes, also run:

```sh
bun run test:e2e
```

For Desktop or Mobile changes, also verify:

```sh
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
bun --filter @kipivo/mobile typecheck
```

## Licensing

By submitting a contribution, you agree that your contribution will be licensed under the [Apache License 2.0](LICENSE).
