# M0: Repository Foundation, Toolchain, CI, and Engineering Docs

> Authoritative upstream architecture: [PLAN.md](../../PLAN.md). This milestone covers M0 only; **do not prematurely create any application or library business code under `packages/*`, `apps/*`, `scripts/*`, or `tests/*`**.

## 1. Objective

Initialize the new monorepo skeleton, root JS/TS and Rust toolchain configuration, local Docker dependencies, GitHub Actions CI, and engineering standards and architecture documentation for subsequent development.

## 2. Deliverables

### 2.1 Root JS/TS Toolchain and Configuration

- `package.json`
  - Configure Bun workspaces (`workspaces.packages = ["packages/*", "apps/*"]`) and `workspaces.catalog` to pin stable tooling dependencies (`typescript`, `turbo`, `oxlint`, `oxfmt`, `lefthook`, etc.).
  - Set `private: true` and `packageManager` (matching the local `bun --version`).
  - Root `scripts`:
    - `dev`: `turbo run dev`
    - `build`: `turbo run build`
    - `lint`: `oxlint`
    - `format`: `oxfmt`
    - `format:check`: `oxfmt --check`
    - `typecheck`: `turbo run typecheck`
    - `test`: `turbo run test`
    - `check`: `bun run format:check && bun run lint && bun run typecheck && bun run test && cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace`
  - Ensure that before any `packages/*` or `apps/*` source exists, `oxlint`, `oxfmt --check`, `turbo run typecheck`, and `turbo run test` all exit cleanly with code `0`.
- `tsconfig.base.json`
  - Strict mode (`strict: true`, `noUncheckedIndexedAccess: true`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `target: "ES2022"`, `skipLibCheck: true`).
- `turbo.json`
  - Manage only the four tasks: `dev` (`persistent: true`, `cache: false`), `build`, `typecheck`, and `test`.
- `oxlint` and `oxfmt` config files (using the standard filenames for the installed versions)
  - Ignore `target/`, `node_modules/`, `dist/`, `.turbo/`, `bun.lock`, and `Cargo.lock`.
- `lefthook.yml`
  - `pre-commit` runs on staged files only:
    - TS/JS/JSON: `oxlint` + `oxfmt --check`
    - Rust (`*.rs`): `cargo fmt --all -- --check`
- `.gitignore`
  - Cover Bun/Node (`node_modules/`, `.turbo/`, `dist/`), Rust (`target/`), env files (`.env`, `.env.local`), OS files (`.DS_Store`), and test artifacts (`playwright-report/`, `test-results/`).

### 2.2 Rust Workspace Skeleton

- Root `Cargo.toml`
  - `[workspace]`: `resolver = "2"`, `members = ["crates/runner", "crates/cli"]`, and **explicitly set** `exclude = ["apps/desktop/src-tauri"]`.
  - Configure `[workspace.package]` and shared `[workspace.lints]`.
- `crates/runner`
  - `Cargo.toml` (crate name `kipivo-runner`) + `src/lib.rs`: export a minimal placeholder function with 1 `#[test]` unit test so `cargo test --workspace` executes a real passing test.
- `crates/cli`
  - `Cargo.toml` (crate name `kipivo-cli`, binary name `kipivo`, path dependency on `kipivo-runner`) + `src/main.rs`: minimal runnable entrypoint (prints version/placeholder info) with zero clippy warnings.

### 2.3 Local Infrastructure and CI

- `docker-compose.yml`
  - `postgres`: `postgres:17-alpine`, port `5432`, default dev credentials `kipivo/kipivo`, database `kipivo`, with `pg_isready` healthcheck and a named volume.
  - `redis`: `redis:7-alpine`, port `6379`, with `redis-cli ping` healthcheck.
- `.github/workflows/ci.yml`
  - Triggers: `push` (`main`) and `pull_request`.
  - Install Bun + Rust (with `rustfmt`, `clippy`) and configure Bun and Cargo caching.
  - Run `bun install --frozen-lockfile` and `bun run check`.
  - Reserve commented placeholders for PostgreSQL 17 / Redis 7 service containers (to be enabled in M1).

### 2.4 Engineering Standards and Architecture Documentation

- `AGENTS.md` (concise, strict, immediately actionable):
  1. **Package count boundary**: `packages/` is fixed to 5 packages (`protocol`, `client`, `i18n`, `ui`, `blocks`); do not add micro-packages; keep DB/Auth/Redis cohesive inside `apps/api`; exclude `apps/desktop/src-tauri` from root `Cargo.toml`.
  2. **Platform isolation boundary**: `packages/protocol` and `packages/client` must not depend on Node/Bun/DOM-specific APIs (`client` only uses host-injected `fetch` and forbids `EventSource`); `packages/ui` is Web-only (encapsulating Tailwind v4 `@theme` tokens) and `apps/mobile` must not depend on `packages/ui`; `packages/blocks` receives platform capabilities via `HostProvider` with zero `if (isDesktop)` hardcoding.
  3. **Rust coding constraints**: No `napi-rs`; prefer `String`, `Arc`, and `.clone()` in business code to avoid complex lifetimes; model/agent vendor names are only allowed inside executor adapters.
  4. **Protocol and state-machine boundary**: All `runs` state transitions must go through the unified conditional update `transitionRun()` in `apps/api`; any Runner WS message change must update `packages/protocol/fixtures/ws-messages.json` in lockstep and pass both TS (Zod) and Rust (serde) bidirectional tests.
  5. **Local security boundary (`PLAN.md` §3.4)**: `run.start` must never carry commands, environment variables, or paths; check commands must be read from `.kipivo.toml` at `base_sha`; `local_path` must only be resolved locally by the runner with git remote validation; worktrees live under `~/.kipivo/worktrees/`; executor env vars use an allowlist and must never pass `runner_token`.
  6. **Quality gate boundary**: `bun run check` may only be strengthened, never weakened.
- `ARCHITECTURE.md`
  - Distilled from `PLAN.md` as a long-term architecture document (excluding milestone plans and changelogs), covering: monorepo dependency direction graph, data model and ownership boundaries, full `runs` state transition table and rules, the three communication channels, local security boundary and `squash` merge rules, and the evolution path from local runner to cloud sandbox.

## 3. Acceptance Criteria

1. `bun install` succeeds and generates `bun.lock`.
2. `cargo test --workspace` generates `Cargo.lock` and passes the placeholder unit test.
3. `bun run check` runs end-to-end and exits with code `0`.
4. `docker compose config` validates `docker-compose.yml` syntax cleanly.
5. `git status` is clean with no extraneous temporary files.
