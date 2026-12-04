# Kipivo Engineering Constraints

## Common Commands

- Initial setup: `bun install --frozen-lockfile`, `docker compose up -d --wait`, `bun run db:migrate`.
- Local development: `KIPIVO_DEV_LOGIN=1 bun run dev`.
- Quality gate: `bun run check` (requires local PostgreSQL and Redis).
- Headless smoke test: `bun run scripts/smoke-runner.ts`. Web golden E2E suite: `bun run test:e2e`.
- After modifying Drizzle schemas, generate migrations via `bun --filter @kipivo/db db:generate`—never hand-write migration snapshots.

## Task Workflow

- Read the relevant `plans/` doc, [ARCHITECTURE.md](ARCHITECTURE.md), and this file before making changes.
- `bun run check` must be 100% green before committing. `check` may only be strengthened; never delete, skip, or relax existing tests or checks.
- Commit messages must follow Conventional Commits (for example, `fix(api): handle expired sessions`), enforced by Lefthook's `commit-msg` hook.
- Any decision that diverges from `ARCHITECTURE.md` must update `ARCHITECTURE.md` with the rationale before changing code.
- Automated tests must never call real LLMs or real coding agents—always use mock executors and recorded fixtures. Real agents are reserved for manual acceptance.
- When a runtime or third-party dependency compatibility bug occurs, check whether upgrading the pinned dependency or toolchain (updating `package.json`, Dockerfiles, and CI pins in lockstep) resolves the root cause first—only add application-level compatibility workarounds if no clean upstream release exists or an upgrade is blocked.

## Structure & Dependencies

- Any new shared package must have **at least two real consumers** (or a clear dependency/bundle-isolation requirement), with its layer and rationale documented in [ARCHITECTURE.md](ARCHITECTURE.md) first. Manage boundaries across three layers:
  - **Platform-agnostic layer** (`protocol`, `client`, `i18n`, `icons`, `tokens`, and future pure logic/parsing packages): zero Node, Bun, or DOM-specific APIs; shared across all three clients and the API.
  - **Web-only rendering layer** (`ui`, `blocks`, and future heavy Web rendering packages such as `diff`, `chat`, `computer`): Web/Desktop only; `apps/mobile` must not import them.
  - **Server foundation layer**: `db` holds the Bun SQL connection factory, Drizzle schema, and migrations, used only by the API and server tooling. `env` provides runtime-agnostic Zod config parsers while scenario schemas remain owned by their respective workspaces. Auth, RBAC, Redis, queries, transaction orchestration, Bots, Routines, Memory, and IM Channels stay cohesive inside `apps/api`. The root Cargo workspace includes only the runner and CLI and explicitly excludes `apps/desktop/src-tauri`.
- Dependency directions follow the graph in `ARCHITECTURE.md`; the following rules are enforced by [.oxlintrc.json](.oxlintrc.json):
  - `protocol` and `client` must not use Node, Bun, or DOM-specific APIs, and must not import `ui`, `blocks`, or `i18n`. `client` uses only host-injected `fetch` and must not use `EventSource`.
  - `ui` targets Web only and imports no other `@kipivo` packages except platform-agnostic `@kipivo/icons` and `@kipivo/tokens`. Tailwind v4 `@theme` bindings stay inside `ui`.
  - Web and Desktop should reuse shadcn components from `@kipivo/ui`. Use `Select` or `DropdownMenu` for dropdowns; raw HTML `<select>` is prohibited.
  - `blocks` receives platform capabilities through `HostProvider`; it must not import Tauri, Expo, or React Native, and must not branch on `if (isDesktop)`.
  - `apps/mobile` must not import `ui` or `blocks`.
  - Public Web routes (`landing.tsx`, `(marketing)`, `(docs)`, `(auth)` route groups) must not import `blocks` or `client`, preventing visitors from downloading console code.
  - `docs` is a standalone static documentation site (`docs.kipivo.com`, TanStack Start + Fumadocs SSG) and must not import `blocks`, `client`, `protocol`, or `apps/api`.
- Route files handle parameter parsing and component assembly only; business logic belongs in `blocks`. Web and Desktop `(console)` routes mirror each other 1:1, rooted at `/console` with workspace pages at `/console/workspaces/$workspaceId/...`. Legacy workspace bookmarks and notification URLs redirect via compatibility routes.
- Frontend apps (`apps/web`, `apps/desktop`, and similar) organize `src/` by responsibility rather than flattening business files into `src/`:
  - `src/routes/`: pure route parameter parsing, loaders, and component assembly;
  - `src/layouts/`: app shells, document frames, and page-level layouts (`Document`, `AppShell`, public/auth layouts);
  - `src/components/`: app-internal shared components reused across features (such as the locale footer);
  - `src/features/<domain>/`: domain-cohesive sections and host adapters (`marketing/`, `auth/`, `console/`, `ops/`, `runner/`, etc.); keep public bundle isolation rules in `.oxlintrc.json` valid whenever restructuring;
  - `src/` root holds only router trees, entry points, global stylesheets, env modules, and runtime glue (`router.tsx`, `routeTree.gen.ts`, `app.css`, `env*.ts`, `locale.ts`, `nitro-*.ts`).
- When a single file exceeds ~400 lines, split it by responsibility (guidance, not enforced by `check`).

## Code Constraints

- Read service process environment variables only at runtime entry points or in `env.ts`. Business modules accept parsed configuration, and config errors report only variable names. Web server config is read through server-only entry points; public variables are read via explicit platform fields.
- `napi-rs` is prohibited in Rust. Prefer `String`, `Arc`, and `.clone()` in business code over complex lifetimes. Model or agent vendor names may appear only inside executor adapters.
- All `runs` state transitions must go through `transitionRun()` in `apps/api` using conditional `WHERE status = :from` updates.
- Whenever any Runner WS message changes, update `packages/protocol/fixtures/ws-messages.json` in lockstep and ensure both TS (Zod) and Rust (serde) bidirectional tests pass.
- Periodic control-plane tasks must not scale linearly with connection count. Command dispatch uses on-demand wakeups; global maintenance jobs run infrequently on a single instance at a time.

## Local Security Boundary

See the full specification in [Local Security Boundary and Merge](architecture/local-security-and-merge.md#local-security-boundary-and-merge).

- `run.start` allows only the fields declared in the protocol table—no commands, environment variables, or paths. Server-to-runner messages must never add executable fields.
- Check configuration must read `.kipivo.toml` from `base_sha`.
- `local_path` is resolved solely from local runner configuration, verified before execution to exist and match `projects.repo_url` on its Git remote.
- Worktrees live under `~/.kipivo/worktrees/`.
- Enforce separate timeouts for the overall run and each individual check; timeouts terminate the entire process group and truncate output.
- Executor environment variables use an explicit allowlist and must never pass `runner_token`.
