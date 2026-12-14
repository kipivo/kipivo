# Kipivo Architecture (Local-first · Canary Baseline)

> Status: Active development baseline on `canary` (pre-launch until merged into `main`).
> Rule: While on `canary`, historical data compatibility is not required; schema and internal boundaries may be refactored freely as long as `pnpm check` passes. Merging into `main` is the GA Freeze Gate that locks `v1` immutable migrations and compatibility matrices.

---

## 1. One-Sentence Overview

**Kipivo Core** on each user machine or bare-metal host is the single business authority for local workspaces; **Kipivo Runner** (Rust) is the high-concurrency execution & persistent PTY engine; a pluggable **Harness layer** (defaulting to `pi`) drives multi-model agent loops and open `SKILL.md` skills; **Desktop, CLI, and Mobile** share one TypeScript client contract; **Kipivo Link** provides device pairing, Noise E2EE, and multiplexed transport; **Kipivo Cloud (`apps/api`)** handles auth, device registry, stateless ciphertext relay, content-free push, and optional cloud sandboxes; **Web (`apps/web`)** serves the marketing landing site and auth/device-revocation portal (zero E2EE private keys, zero workspace content).

---

## 2. Core Object Model & Five Product Pillars

```text
Host (Local Machine / 64-Core Bare-Metal Factory / Optional Cloud Sandbox)
 └─ Workspace (Policy, Skills, Memory, Goals, Device Authorization Boundary)
     └─ Project (Git Repository or Non-Git Local Directory)
         └─ Worktree / Session (Isolated Worktree, Dev Port, Persistent PTY Group)
             └─ Run DAG (Turn Tree: Checkpoint Forking, Subagents, Best-of-N Racing)
```

1. **High-Concurrency Execution & Persistent PTY Engine (`crates/runner` + `packages/core`)**:
   - Git worktree isolation, `base_sha` `.kipivo.toml` bootstrap/check verification, non-Git directory projects (`directory`), merge strategies (`ff` / `squash` / `rebase` / `keep_branch`), Git checkpoints, `portable-pty` + headless VT screen snapshots (supporting Agent terminals and Human Takeover), configurable concurrency (`1..=64`), optional Cloud Sandbox reusing the exact same Runner wire protocol.
2. **Pluggable Harness (`pi`) & Open Skill System (`packages/core/src/agents` + `packages/daemon` + `crates/runner`)**:
   - `HarnessAdapterPort` decouples Core from any single agent loop, with **`PiHarnessAdapter`** (`@earendil-works/pi-agent-core` / `@earendil-works/pi-ai`) as the default adapter;
   - All file/shell/PTY tool calls from `pi` bridge through `RunnerPort` (never raw host `fs`/`child_process`) and pass through Core `PolicyEngine` + `Approval(digest)` gates;
   - Open **AgentSkills (`SKILL.md`)** progressive discovery (`project .kipivo/skills & .agents/skills → global ~/.kipivo/skills → built-in`); Turn DAG / checkpoint forking, `queue`/`interrupt` steering, inline diff review comments fed back to agents, external CLI adapters (Claude Code / Codex CLI), MCP host, budgets.
3. **Proactive Harness (`packages/core` + optional `apps/api`)**:
   - Persistent `Goal` tracks, `Routine` triggers (Cron/Webhook/CI/error queue), lightweight `Decision Model` gate (`act`/`wait`/`log`/`ask_human`), 3-layer conflict-aware memory (append-only JSONL → Goal state → two-phase consolidated `MEMORY.md` with `[CONFLICT]` flags), built-in SQLite **FTS5** offline search, Issue/IM/Webhook integrations, voice transcription.
4. **Three Native Clients + Web Portal (`apps/desktop` · `apps/cli` · `apps/mobile` · `apps/web`)**:
   - **Desktop (Tauri 2)**: Multi-host/worktree recursive split-pane cockpit (Chat + interactive PTY + docked Diff Review + Check Logs + Checkpoint Timeline), system tray, Rust UDS/Named Pipe bridge (zero TCP exposure);
   - **CLI (`apps/cli`, TypeScript)**: Unified `kipivo` entrypoint—thin client commands sharing `@kipivo/client` (`--host` E2EE, `--json` NDJSON, `kipivo pty attach`) plus `kipivo serve` lazy-loading `@kipivo/daemon`;
   - **Mobile (Expo RN)**: QR pairing, one-tap approval, inline diff review, PTY read-only snapshots (opt-in `pty:write`), Expo DOM virtualized diff reader, iOS Live Activity, voice input, content-free push deep links;
   - **Web (`apps/web`)**: Marketing landing site, download distribution, Passkey/OAuth login & Desktop/Mobile auth callbacks, lost-device revocation.
5. **Guarded Self-Evolution (`packages/core/src/evolution` + `crates/runner`, Phase 7)**:
   - Best-of-N parallel worktree racing, deterministic `base_sha` ranking, strict L1/L2/L3 kernel boundaries (`SOUL.md`, `.kipivo.toml`, Runner, Schema, Auth, eval/gate scripts, signing keys immutable), state-aware Canary Watchdog with `sqlite.backup()` + compatibility manifest.

---

## 3. System Topology

```mermaid
flowchart TD
  subgraph Host["User Machine / 64-Core Bare-Metal Host (Host Runtime)"]
    DesktopUI["Desktop WebView (React)\nSplit-Pane Cockpit · Interactive PTY · Diff Review"]
    TauriBridge["Tauri Rust Shell\nUDS/Pipe Proxy Bridge · Holds Local Token · Tray"]
    CLI["CLI (apps/cli · kipivo)\nThin Client Commands + kipivo serve Lazy Loader"]
    Core["Kipivo Core + Daemon (Node 24 LTS)\nCQRS-Lite · Policy/Approval · HarnessAdapter (pi) · Skills · Goal/Memory"]
    DB["SQLite WAL + FTS5 (core.db · node:sqlite)\n+ Append-Only JSONL Logs & Content-Addressed Blobs"]
    Runner["Kipivo Runner (Rust kipivod · Detached Session)\nWorktree · base_sha Checks · Merge · PTY/VT · 1..64 Concurrency"]
    LinkAgent["Kipivo Link Connector (Phase 4 Plugin)\nLAN / Mesh Direct + Outbound WSS Relay"]

    DesktopUI <-->|"Tauri invoke + Channel (TauriIpcRpcLink)"| TauriBridge
    TauriBridge <-->|"UDS / Named Pipe (0600 · Zero TCP)"| Core
    CLI <-->|"UDS / Named Pipe (LocalUdsRpcLink)"| Core
    Core --> DB
    Core <-->|"Local UDS / Named Pipe (runner wire)"| Runner
    Core <--> LinkAgent
  end

  subgraph Cloud["Kipivo Cloud (apps/api · Thin Edge · Zero Content)"]
    Auth["Passkey / OAuth Accounts · Device Public Keys & Revocation"]
    Relay["Stateless Noise Ciphertext Relay"]
    Push["Content-Free Push & Channel Gateway"]
    CloudDB["packages/db (PostgreSQL + Drizzle)"]
    Sandbox["Optional Cloud Sandbox (Standard kipivod)"]

    Auth --> CloudDB
    Relay --> CloudDB
    Push --> CloudDB
  end

  subgraph WebPortal["Web Portal (apps/web · Zero Private Keys / Zero Content)"]
    Web["Landing Site · Downloads · Auth Callbacks · Device Revocation"]
  end

  subgraph RemoteClient["Remote Client (Native OS Keystore)"]
    Mobile["Mobile (Expo RN)\nApprovals · Inline Diff · PTY Snapshot · Voice · Live Activity"]
  end

  LinkAgent <-->|"Outbound WSS (Optional)"| Relay
  Core -.->|"Content-Free Push Trigger"| Push
  Core -.->|"Optional Remote Execution"| Sandbox
  Mobile <-->|"1. LAN / 2. Tailscale Mesh"| LinkAgent
  Mobile <-->|"3. Noise E2EE Relay Fallback"| Relay
  Web <-->|"HTTPS (Auth / Devices Only)"| Auth
  TauriBridge -.->|"System Browser OAuth/Passkey"| Web
  Mobile -.->|"System Browser OAuth/Passkey"| Web
```

---

## 4. Repository Structure & Enforced Dependency Rules

Packages and apps are created incrementally per phase (no empty placeholder packages).

```text
kipivo/
├─ apps/
│  ├─ desktop/        # Tauri 2 shell (Rust UDS/Pipe bridge + tray) + Split-Pane Cockpit UI
│  ├─ mobile/         # Expo RN companion app
│  ├─ cli/            # TS unified host entrypoint kipivo (thin client + kipivo serve lazy-loading @kipivo/daemon)
│  ├─ web/            # Marketing landing site + Passkey/OAuth auth callbacks + device revocation
│  └─ api/            # (private) Kipivo Cloud backend (Auth, device registry, Noise relay, push, optional sandbox)
│
├─ packages/
│  ├─ protocol/       # [SSOT] ./domain · ./client · ./runner (Zod schemas + JSON Schema export)
│  ├─ auth/           # Shared sign-in/sign-up/PKCE/OAuth contracts & helpers (. ./client ./server)
│  ├─ contract/       # oRPC contracts: ./core (local daemon) and ./api (cloud API)
│  ├─ client/         # Shared client SDK: pluggable Transport/RpcLink, dual cursors, idempotency, reconcile
│  ├─ link/           # (Phase 4) Noise XX/IK E2EE, pairing, priority multiplexed frames (./node ./native)
│  ├─ core/           # Pure business kernel (depends ONLY on protocol; external I/O via ports/)
│  ├─ storage/        # Local persistence (Node 24 node:sqlite + FTS5 + backup(), JSONL logs, content-addressed blobs)
│  ├─ daemon/         # Local server composition (core + storage + pi harness + runner + transport, UDS/Pipe, lock)
│  ├─ db/             # (Phase 4) Cloud PostgreSQL + Drizzle schema (apps/api only)
│  ├─ i18n/           # Shared locale negotiation, messages and React bindings
│  ├─ ui/             # Design system: ./tokens ./icons ./web (zero domain concepts)
│  ├─ features/       # Cross-client features: ./chat ./diff ./review ./approvals ./pty ./cockpit (headless + ./web)
│  └─ test-kit/       # Fakes (Runner, Harness, Relay, Clock, IDs) & shared Golden Fixtures
│
├─ crates/
│  ├─ wire/           # Slim Rust wire types mirroring ONLY @kipivo/protocol/runner (validated by Golden Fixtures)
│  └─ runner/         # kipivod: Worktree, base_sha checks, merge, Checkpoint, portable-pty + VT, spool, Watchdog
│
├─ docs/              # adr/ · architecture/ · protocols/ · security/ · operations/ · product/
├─ tests/             # contracts/ · integration/ · e2e/ · security/ · release/
└─ tools/             # architecture-checks/ · protocol-sync/
```

### Dependency Matrix (Enforced by `tools/architecture-checks/run.mjs`)

```text
apps/desktop     -> auth(shared/client), features, i18n, ui, client, contract, protocol
apps/mobile      -> auth(shared/client), features(headless), i18n, ui(tokens/icons), client, contract, protocol
apps/cli         -> client, contract, protocol (+ optional link; ONLY commands/serve.ts may dynamically import daemon)
apps/web         -> auth(shared/client), i18n, ui, contract(api-only), protocol
apps/api         -> auth(shared/server), db, contract, link, protocol
packages/daemon  -> core, storage, contract, protocol (+ optional link; mounts pi harness adapter)
i18n             -> no workspace dependencies
features         -> i18n, ui, client, protocol
client           -> contract, protocol (+ optional link plugin)
auth             -> protocol
core             -> protocol
storage          -> protocol (+ BotStore SQLite query helpers on the same connection, ADR-002)
db               -> protocol
link             -> protocol
```

Forbidden:

- Any cross-dependency between `apps/*`.
- `desktop | mobile | web` depending on `core | storage | daemon | db`.
- Any file in `apps/cli` outside `src/commands/serve.ts` importing `daemon | core | storage`.
- `packages/daemon` depending on `db`; `apps/api` depending on `core | storage | daemon`.
- `apps/web` depending on `features | client | link | contract/core`.
- `apps/mobile` importing `*/web`, `react-dom`, or `link/node`.
- `packages/ui` depending on `features | client | core | storage | daemon`.
- `packages/core` importing `node:sqlite`, `node:fs`, `node:child_process`, `node:net`, or third-party Harness SDKs directly (must go through `ports/`).
- Cross-domain cycles inside `packages/daemon/src/{runtime,adapters,bot,assistant,shared}` or `packages/storage/src/{core,bot,assistant}`, or UI/Tauri imports inside `apps/desktop/src/lib/` (see [ADR-016](docs/adr/ADR-016.md)).

---

## 5. Core Engineering Invariants

1. **Single-Transaction CQRS-Lite**: Every state mutation in Core runs in one SQLite `BEGIN IMMEDIATE` transaction writing: `command_receipts` (idempotency) + entity state (optimistic `expectedVersion`) + FTS5 index + `workspace_events` (`workspaceSeq`) + `outbox` (stable `executionId`/`notificationId`).
2. **Three-Mode Lifecycle**:
   - _Core crash / hot restart_: `kipivod` stays alive in a detached session spooling events; Core reconnects and reconciles by `executionId`.
   - _Explicit stop (`kipivo daemon stop` / Desktop full quit)_: Core sends `runner.shutdown`; `kipivod` terminates all Process Group / Windows Job Object children cleanly.
   - _Host reboot / power loss_: Unclaimed active `executionId`s become `unknown` / `interrupted`; orphaned temp artifact staging files are GC'd.
3. **Reliability & Trust Boundaries**:
   - Link is transport + Noise E2EE, **never** a durable offline queue; offline clients store drafts locally and never silently replay expired approvals, cancels, or terminal input.
   - Approvals bind canonical SHA-256 `digest`; content drift returns `DIGEST_MISMATCH`.
   - Unknown outcomes require explicit reconciliation, never blind retry of side effects.
   - PTY high-frequency streams (`ch=2`) use sliding-window backpressure + `pty.snapshot` alignment and never block `ch=0` control/cancel/approval frames.
   - Four deployment deliverables: **Host Runtime Bundle** (`node` 24 + `kipivod` + `cli.mjs`/`daemon.mjs` + thin `PATH` shim), **Desktop Installer** (Tauri 2 embedding Host Runtime), **Mobile App**, and **Cloud (`apps/api` + PG) + Web (`apps/web`)**.

---

## 6. Architecture Decision Records

See [docs/adr/README.md](docs/adr/README.md) for ADR-001 through ADR-016.

---

## 7. Phased Delivery Roadmap (`canary` → `main`)

The [local developer preview](docs/canary-plan.md) requires a Kipivo account. Desktop and CLI use the existing Better Auth service for sign-in. With a valid local session, users can restart clients and work locally while Kipivo services are unreachable. Sign-in alone does not register a device or enable remote access, relay, push, or cloud sync. A hosted model still needs connectivity to the selected provider.

| Phase         | Scope                                                                                                                                                                                | Exit Gate                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| **0**         | `canary` branch, `protocol` (Phase 1 subset + `runner` with PTY), `test-kit` fixtures, `crates/wire`, `tools/architecture-checks`, `tools/protocol-sync`, ADR-001..015               | `pnpm check` green; CI blocks boundary and TS/Rust wire drift                                                              |
| **1**         | Local closed loop (watershed): `core`, `storage`, `daemon`, `contract`, `apps/cli` (`kipivo serve`), `crates/runner` (`portable-pty` + VT), `PiHarnessAdapter`, `SKILL.md` loader    | After login, offline task → `pi` run (with Skill & PTY) → approval → check → merge. Crash recovery with no duplicate runs. |
| **1.5**       | Packaging PoC: Host Runtime + Tauri 2 (Rust UDS bridge, macOS Hardened Runtime + JIT entitlements, Windows signing)                                                                  | Installed cold-start & process-tree cleanup verified                                                                       |
| **2**         | `client`, `ui`, `features`, `apps/desktop` (Split-Pane Cockpit, interactive PTY + Human Takeover, inline Diff review feedback, Checkpoint timeline) + full CLI (`kipivo pty attach`) | Desktop & CLI live-synced; split-pane never drops PTY; window close preserves tasks                                        |
| **3**         | Workspace export/import, `sqlite.backup()` online backup, cross-machine restore rebinding, redacted diagnostic bundles                                                               | Restore workspace from Machine A to Machine B cleanly                                                                      |
| **4**         | `link` (Noise `XX`/`IK` + priority mux), `db`, `apps/api`, `apps/web` (Landing + Auth + Device revocation)                                                                           | Browser auth flow, QR Noise pairing, instant local revocation, zero relay plaintext, CLI `--host` E2EE                     |
| **5**         | `apps/mobile` (Approvals, inline Diff, PTY snapshots, Expo DOM Diff, Live Activity, voice, content-free push)                                                                        | Remote dispatch/approval/catch-up, idempotent retries, PTY never blocks cancel                                             |
| **6**         | Proactive Harness: `Goal`, `Routine`, `Decision Model`, 3-layer conflict-aware memory, MCP host, Issue/IM channels                                                                   | Goal survives restart; traceable memory with `[CONFLICT]`; noise-gated notifications                                       |
| **7**         | LAN/Tailscale Mesh direct, 64-core bare-metal tuning, optional Cloud Sandbox, guarded Best-of-N self-evolution + state-aware Watchdog                                                | Independent security review per capability                                                                                 |
| **GA Freeze** | Merge `canary` → `main`                                                                                                                                                              | Lock `v1` baseline migrations & pass full acceptance matrix                                                                |
