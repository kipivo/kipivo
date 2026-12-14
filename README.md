# Kipivo

**Local-first, high-concurrency engineering control plane for autonomous coding agents.**

Every laptop or bare-metal host runs **Kipivo Core** (the sole business authority over local SQLite `core.db` via Node 24's built-in `node:sqlite`) paired with **Kipivo Runner** (`kipivod` in Rust: isolated Git worktrees, `base_sha` `.kipivo.toml` verification, persistent `portable-pty` + headless VT snapshots, and `--max-concurrency 1..=64` execution pools). Desktop, CLI, and Mobile connect over local UDS/Named Pipe or end-to-end encrypted Noise XX/IK tunnels (`@kipivo/link`) with zero plaintext stored in the cloud.

## Architecture & Repository Layout

See [ARCHITECTURE.md](ARCHITECTURE.md), [AGENTS.md](AGENTS.md), and [docs/adr/README.md](docs/adr/README.md) (ADR-001 through ADR-015).

```text
kipivo/
├─ apps/
│  ├─ desktop/        # Tauri 2 shell (Rust UDS bridge + sidecar lifecycle) & recursive split-pane Cockpit
│  ├─ mobile/         # Expo companion app (Noise XX/IK pairing, approval/diff steer, read-only PTY, zero-content push)
│  ├─ cli/            # Unified `kipivo` CLI (thin oRPC client + `--host` E2EE + lazy `kipivo serve` daemon)
│  ├─ web/            # TanStack Start + Nitro SSR Landing, Passkey/OAuth portal, & device revocation
│  └─ api/            # Vite + Nitro v3 + Hono + oRPC Cloud edge (Auth/PKCE, device registry, stateless E2EE relay, channels)
├─ packages/
│  ├─ protocol/       # [SSOT] ./domain, ./client, ./runner (synced with Rust crates/wire)
│  ├─ contract/       # oRPC contracts: ./core (local daemon) & ./api (cloud edge)
│  ├─ client/         # Shared SDK for Desktop, Mobile, & CLI (Tauri bridge, cursor sync, E2EE fetch)
│  ├─ link/           # Noise XX/IK E2EE, priority mux (ch=0..3), LAN/Mesh/Relay SmartHostTransport
│  ├─ core/           # Pure domain kernel (PolicyEngine, Review, BudgetGuard, MCP bridge, Evolution L1/L2/L3, Best-of-N, CanaryWatchdog)
│  ├─ storage/        # Node 24 built-in node:sqlite (WAL, FTS5, online backup(), workspace export/import, redacted diagnostics)
│  ├─ context/        # Runtime-agnostic context compiler (Goals, Routines, 3-layer [CONFLICT] memory, SKILL.md)
│  ├─ daemon/         # Local daemon assembly (Core + SQLite + PiHarnessAdapter + ExternalCliAdapter + kipivod + HostLinkConnector + service installer)
│  ├─ auth/           # Cloud Auth & PKCE helpers (client/server split)
│  ├─ db/             # Cloud PostgreSQL + Drizzle ORM via @voidmix/drizzle
│  ├─ i18n/           # English + Simplified Chinese via @voidmix/intl
│  ├─ ui/             # Design tokens and @voidmix/ui web primitives
│  ├─ features/       # Headless controllers (approvals, diff, cockpit) + ./web views
│  └─ test-kit/       # Cross-language Runner Golden Fixtures & test harnesses
├─ crates/
│  ├─ wire/           # Rust Runner wire protocol (validated against @kipivo/protocol/runner fixtures)
│  └─ runner/         # Rust `kipivod` binary (#![forbid(unsafe_code)], worktree, PTY/VT, concurrency pool)
└─ tools/
   ├─ architecture-checks/  # Dependency & import boundary enforcement
   ├─ protocol-sync/        # TS <-> Rust Golden Fixture verification
   ├─ packaging/            # Sidecar staging & bare-metal Host Runtime installer (`install.sh`)
   └─ ga-freeze/            # GA readiness verifier (`pnpm check:ga`)
```

## Prerequisites

- **Node.js** `>= 24.0.0` (built-in `node:sqlite` with FTS5 and `backup()`)
- **pnpm** `12.x` (see `packageManager` in `package.json` for the pinned version)
- **Rust** stable toolchain (`cargo`, `rustfmt`, `clippy`)

## Quick Start

```bash
# Install workspace dependencies
pnpm install

# Run the full verification gate (lint, format, arch, protocol, Rust + Tauri, build, typecheck, tests)
pnpm check

# Verify GA freeze readiness checklist
pnpm check:ga
```

CI also runs desktop conversation and cockpit regressions in Chromium and WebKit.
After the workspace build, run them locally with these commands.

```bash
pnpm --filter desktop exec playwright install chromium webkit
pnpm --filter desktop test:composer
```

The browser tests use isolated profiles and simulated RPC responses. The integration
tests in `pnpm check` exercise the local daemon and SQLite with temporary state.

### Language and account access

Web and Desktop support English and Simplified Chinese. The first render uses the
`kipivo.locale` cookie, then `Accept-Language`, then English. The language selector
saves the choice in a cookie and local storage. Mobile hosts can supply a locale
to `MobileCompanionShell` and call `setLocale` without resetting navigation.

Keep shared strings in `packages/i18n/src/common.ts` and app-specific translations
in the matching `web` or `desktop` catalogs. Run `pnpm --filter @kipivo/i18n build`
and `pnpm --filter @kipivo/i18n test` to check key and ICU argument parity.

The Web portal provides `/sign-in` and `/sign-up`. Email and password work with
the local API. Magic links and recovery emails require mail delivery, and live
GitHub and Google sign-in require their respective OAuth credentials.

### Run Local Host Runtime

```bash
# Sign in first. The desktop and CLI use separate sessions and the same per-user profile.
node apps/cli/dist/index.js auth login

# Start local Core daemon over Unix Domain Socket (0600, zero TCP)
node apps/cli/dist/index.js serve --runner-bin target/debug/kipivod

# In another terminal, check the signed-in host
node apps/cli/dist/index.js status
node apps/cli/dist/index.js workspaces
node apps/cli/dist/index.js skills
```

A valid Kipivo session works offline until its last confirmed expiration. Signing in
does not register a remote device. The local daemon keeps running after logout.
Online model providers still require their own network access and API keys.
Configure keys in Desktop settings or the CLI secrets vault for this account.
Signed-in hosts ignore machine-wide provider keys.

For a self-hosted deployment, set `KIPIVO_WEB_ORIGIN` and `KIPIVO_API_URL`.
The `auth login` flags `--web-origin` and `--api-url` override those defaults.
Set `KIPIVO_RUNNER_BIN` to point to a local Runner, or use `--runner-bin`
with `serve` or `daemon install` to override it.
See [server configuration](docs/operations/deployment.md#environment-configuration).

For a completed Git run, use `kipivo run diff --workspace <id> --run <id>` to
review the changes. Pass the returned `digest` to `run check --digest`, then use
`run merge --digest <digest> --expected-head <expectedHeadSha> --strategy squash`
with the same workspace and run flags. A changed worktree needs a new review
and check. See [the canary plan](docs/canary-plan.md) for the full workflow.

### Personal Bots

Open **My Bots** or run `kipivo bot create --name Guide`. Each Bot gets a private
workspace. Chat without a folder, or link several folders for source search.
Folders start read-only by default. Choose one writable target for each task and
approve changes as they occur. See [setup and the CLI](docs/operations/bot-host.md),
[Pi tools and web access](docs/operations/bot-extensions.md), [local indexes](docs/operations/bot-knowledge.md), [scheduled reports](docs/operations/bot-plans.md),
[scheduled and event-driven tasks](docs/operations/bot-automations.md), [execution environments](docs/operations/bot-sandbox.md),
[conversations and memory](docs/operations/bot-library.md), [multi-Bot goals](docs/operations/bot-jobs.md),
[browser controls](docs/operations/bot-browser.md), [Linux hosting](docs/operations/bot-hosting.md)
and the [roadmap](docs/bot-roadmap.md).

The state root defaults to `~/.kipivo`. Use the same absolute `KIPIVO_STATE_DIR`
for Desktop and CLI. Each profile lives under `users/<SHA-256(user.id)>`.
This canary uses a new SQLite baseline and leaves unowned shared data untouched.
Sign in separately on each surface. Use separate OS users for untrusted operators.

### Deployment

See [docs/operations/deployment.md](docs/operations/deployment.md) for Docker, Cloudflare Workers, Railway, and bare-metal Host Runtime (`tools/packaging/install.sh` + `kipivo daemon install`) deployment guides.

## Agent Skills

The bundled `find-skills` skill lives in `.agents/skills/find-skills/` (with `.claude/skills/find-skills` symlinked). Kipivo Core automatically discovers `SKILL.md` skills across project (`.kipivo/skills/`, `.agents/skills/`), account (`<profile>/skills/`), and builtin scopes while routing any executable skill script strictly through `PolicyEngine` + `RunnerPort`.

## License

Apache-2.0 — see [LICENSE](LICENSE).
