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
│  ├─ ui/             # Design tokens, i18n, and @voidmix/ui web primitives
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
- **pnpm** `11.x`
- **Rust** stable toolchain (`cargo`, `rustfmt`, `clippy`)

## Quick Start

```bash
# Install workspace dependencies
pnpm install

# Run the full verification gate (lint, format, arch, protocol, Rust + Tauri, build, typecheck, tests, GA 6-gate matrix)
pnpm check

# Verify GA freeze readiness checklist
pnpm check:ga
```

### Run Local Host Runtime

```bash
# Start local Core daemon over Unix Domain Socket (0600, zero TCP)
node apps/cli/dist/index.js serve --runner-bin target/debug/kipivod

# Check daemon health or inspect workspaces / skills
node apps/cli/dist/index.js status
node apps/cli/dist/index.js workspaces
node apps/cli/dist/index.js skills
```

### Deployment

See [docs/operations/deployment.md](docs/operations/deployment.md) for Docker, Cloudflare Workers, Railway, and bare-metal Host Runtime (`tools/packaging/install.sh` + `kipivo daemon install`) deployment guides.

## Agent Skills

The bundled `find-skills` skill lives in `.agents/skills/find-skills/` (with `.claude/skills/find-skills` symlinked). Kipivo Core automatically discovers `SKILL.md` skills across project (`.kipivo/skills/`, `.agents/skills/`), global (`~/.kipivo/skills/`), and builtin scopes while routing any executable skill script strictly through `PolicyEngine` + `RunnerPort`.

## License

Apache-2.0 — see [LICENSE](LICENSE).
