# Wave 7: Local-First Agent IDE Evolution (`M28 – M32`)

> **Strategic Goal**: Evolve Kipivo from a Console-first cloud workbench into a **Local-first Agent IDE + Control-Plane-first Team Governance hybrid** on **Tauri 2 + Rust `kipivod`**, preserving 100% of Kipivo's `M0–M27` control plane, RBAC, approval state machine, IM channels, Cloud Sandbox, and Mobile assets while absorbing high-leverage desktop Agent IDE patterns (split-pane workbench, persistent Rust PTY with Chat/CLI switching, local preview with Design Mode + Vercel `agent-browser`, mobile emulator panels, transparent `SOUL.md`/`MEMORY.md` Bot Homes, and build-less declarative TSX plugins).
>
> **Single Source of Truth Alignment**:
>
> - [ARCHITECTURE.md](../ARCHITECTURE.md) remains the source of truth for **currently implemented** architecture. Each milestone (`M28–M32`) MUST update [ARCHITECTURE.md](../ARCHITECTURE.md), the relevant `architecture/*.md` guides, and [.oxlintrc.json](../.oxlintrc.json) **before or alongside** introducing new packages, state transitions, or Runner protocol capabilities.
> - [AGENTS.md](../AGENTS.md) and [architecture/local-security-and-merge.md](../architecture/local-security-and-merge.md) remain strictly enforced.

---

## 1. Target Dual-Mode Architecture

```mermaid
flowchart TD
  subgraph Clients["Clients (share @kipivo/protocol · client · i18n)"]
    Desktop["apps/desktop (Tauri 2)"]
    Web["apps/web (TanStack Start)"]
    Mobile["apps/mobile (Expo RN)"]
  end

  subgraph WebRender["Web-Only Rendering Layer (Web & Desktop only; forbidden in Mobile)"]
    WB["packages/workbench (Split-Pane / Preview / Emulator / Plugin Host)"]
    Term["packages/terminal (@xterm/xterm WebGL isolated bundle)"]
    Chat["packages/chat"]
    Blocks["packages/blocks"]
    Diff["packages/diff"]
    UI["packages/ui (Tailwind v4 + Base UI)"]
  end

  subgraph LocalDaemon["Local Rust Daemon (crates/runner · kipivod)"]
    LocalApi["Local Facade (Unix Socket / Loopback WS + SQLite)"]
    PtyHost["PTY Host (portable-pty + headless VT snapshot)"]
    FsWatch["File & Shallow .git Watcher (notify)"]
    DevProxy["Local Dev Proxy (iframe preview + Design Mode probe)"]
    EmuBridge["Emulator Bridge (iOS serve-sim / Android scrcpy)"]
    AgentBrowser["Vercel agent-browser CLI (--cdp)"]
    BotFs["Bot Home Sync (SOUL.md / MEMORY.md CAS)"]
    Worktree["Worktree / ACP / .kipivo.toml Boundary"]
  end

  subgraph ControlPlane["Cloud / Team Control Plane (apps/api · Bun + PG + Redis)"]
    Api["oRPC / SSE / RBAC / transitionRun() / Approvals / IM / Billing / Sandbox"]
  end

  Desktop --> WB
  Web --> WB
  WB --> Term
  WB --> Chat
  WB --> Blocks
  WB --> Diff
  WB --> UI

  Desktop -->|"Local Mode: zero-server boot"| LocalApi
  Desktop -->|"Cloud / Team Mode"| Api
  Web --> Api
  Mobile --> Api
  LocalDaemon <-->|"/ws/runner (bidirectional protocol)"| Api
```

---

## 2. Non-Negotiable Architecture & Security Invariants

1. **Three-Layer Shared-Package Policy & Acyclic Graph**:
   - Planned Web-only packages (`@kipivo/workbench` in `M28`, `@kipivo/terminal` in `M29`) both serve **two real consumers** (`apps/web` and `apps/desktop`) and isolate heavy dependencies (`@xterm/xterm` WebGL, split-tree state, preview/emulator canvases) away from public Web routes and `apps/mobile`.
   - `packages/workbench` and `packages/terminal` receive all native/host capabilities through `HostProvider`—they must **never** import `@tauri-apps/**`, `expo*`, `react-native*`, or branch on `if (isDesktop)`.
   - Acyclic direction: `apps/{web,desktop}` -> `@kipivo/workbench` -> (`@kipivo/terminal`, `@kipivo/chat`, `@kipivo/blocks`, `@kipivo/diff`, `@kipivo/ui`).
2. **Local Security Boundary Zero-Compromise**:
   - Cloud `run.start` messages must **never** add executable commands, environment variables, or filesystem paths.
   - Local interactive PTYs, Local Dev Proxy, Mobile Emulators, Local SQLite, and `agent-browser` are strictly **local-host capabilities** authenticated by local `0600` credentials / Tauri native host—never arbitrary remote shell execution pushed from `apps/api`.
   - `.kipivo.toml` checks continue to be read from `base_sha` (Git projects) or pre-execution bound folder (directory projects).
3. **Protocol Lockstep**:
   - Any new `/ws/runner` capability flag or frame updates `packages/protocol/fixtures/ws-messages.json` and passes both TS Zod and Rust serde tests.
4. **Testing Discipline**:
   - Automated tests never call real LLMs or real coding agents; use mock runtimes, fake PTY/CDP/emulator backends, and deterministic clocks. Keep `bun run check` 100% green at every milestone.

---

## 3. Milestone Breakdown (`M28 – M32`)

### Inflection Point 1 — Reshaping the Core Daily Product (`M28 + M29`)

> **Release Strategy**: Complete `M28 + M29` before public Beta (`R1–R4`) so first-time users immediately experience a zero-server local Agent IDE with split panes, persistent Rust PTYs, and Chat/CLI switching while seamlessly connecting to Kipivo's Cloud/Team Control Plane when ready.

#### [M28: Split-Pane Workbench Cockpit & Local-First Dual-Mode Runtime](m28-workbench-split-panes-local-first.md)

- **Workbench Engine (`packages/workbench`)**: Recursive binary split tree (`SplitNode` + `TabGroupNode`) with **partition-unique `entityId` / `paneKey` flat state addressing** so dragging, splitting, or merging tabs never tears down active sessions or unsent drafts; composes existing `@kipivo/chat`, docked `@kipivo/diff` (with live `M17B`/`M17C` inline comments & AI Pre-Review side by side), and lightweight file explorer/viewer panels.
- **Multi-Worktree Cockpit, Setup Bootstrap & Port Discovery**: Unified sidebar listing `Local Repos` + `Cloud Workspaces` with live per-worktree badges (`running`, `needs_you`, `awaiting_review`, changed file count), quick worktree creation, `Cmd+K` jump across all repos/tabs, `.kipivo.toml` `[worktree.setup]` (read from `base_sha` for ignored-file copying, dependency install, and deterministic port offsets), and live listening-port detection per worktree.
- **Local-First `kipivod` (`crates/runner`)**: Embedded local SQLite (`~/.kipivo/local.db`) + local authenticated Unix socket / loopback API facade + Rust `notify` shallow `.git` watcher (`HEAD`, `index`, `refs`, 50 ms coalescing). Desktop boots directly into local projects with **zero account, zero Postgres, and zero Redis**, and upgrades to Cloud/Team Mode on demand while automatically enforcing Workspace RBAC and approval rules when linked.

#### M29: Persistent Rust PTY Daemon, Dual-Track Chat ↔ Terminal Switching & AI Vault

- **Rust PTY Host (`crates/runner/src/pty/`)**: `portable-pty` (macOS/Linux/Windows ConPTY) + in-memory headless VT emulator (`vt100`) producing instant ANSI/scrollback snapshots on reconnect, bounded binary-framed local streaming, and `O_NONBLOCK` stall protection so live shells and CLI agents survive Desktop restarts and reloads. (Optional follow-up: Unix `SCM_RIGHTS` master FD handover across daemon upgrades.)
- **Isolated WebGL Terminal (`packages/terminal`)**: Lazy-loaded `@xterm/xterm` + WebGL/fit/search/web-links addons, supporting nested sub-splits inside a terminal tab.
- **Dual-Track Chat ↔ Terminal Switching**:
  - **Track A (In-place toggle, `Cmd+Shift+J`)**: For PTY-hosted Claude Code / Codex sessions, `kipivod` tails disk JSONL transcripts (reusing `M17E` terminal hooks) and lets the user toggle the same `entityId` between `'terminal'` and `'chat'` views without killing the process.
  - **Track B (Structured ACP ↔ PTY handoff)**: For Kipivo `M6` ACP / Bot runs, support **Continue in Terminal** (resume/snapshot handoff into a new PTY tab) and **Continue in Chat** without mutating the original tab.
- **AI Vault & Cross-Agent Session Handoff**:
  - Automatically scan and index pre-existing local disk transcripts from installed CLI agents (Claude Code, Codex, OpenCode, Cursor, etc.) into local SQLite FTS so first-time Local-First installs open with searchable session history rather than an empty state.
  - Support one-click **Resume in Chat / Terminal** and structured **Session Handoff Snapshot** generation to transfer active context seamlessly across accounts or agents (e.g., Claude Code hitting a quota limit -> handing off to Codex or a second profile).
- **Local Subscription Usage Bar & Zero-Logout Account Switching**:
  - Surface real-time local Claude / Codex subscription usage windows, reset countdowns, and one-click profile switching in the workbench status bar (extending `M17E` `executor_profiles` discovery without ever transmitting credentials to the cloud control plane).

---

### Inflection Point 2 — Visual Loop, Transparent Memory & Ecosystem (`M30 – M32`)

#### M30: Local Preview Browser, Design Mode, Vercel `agent-browser` & Mobile Emulators

- **Local Dev Preview + Design Mode (90% local frontend loop)**:
  - `kipivod` runs a lightweight local HTTP/WS reverse proxy wired directly to M28's auto-detected worktree dev ports (`3000`/`5173`/`8080`, etc.), stripping `X-Frame-Options` / `frame-ancestors` and injecting a lightweight Design Mode probe script for one-click preview launch.
  - Frontend `PreviewPane` renders in a native `<iframe>` inside any split pane—60 fps, crisp text, zero z-index clipping against popovers/menus, shared across Tauri Desktop and Web.
  - Design Mode probe captures hover highlight, keyboard parent/child DOM navigation, **React Fiber component & Vite/Webpack/Turbopack source path extraction** (filtering framework wrappers), outer/neighborhood HTML, computed CSS, and recent console/network errors, dropping them as a structured context attachment into the active Chat or PTY pane.
- **Vercel `agent-browser` Integration + CDP Screencast Fallback (10% automation / external-site / remote loop)**:
  - Bundle/manage Vercel `agent-browser` (Rust CLI + `--cdp`) behind `kipivo browser ...` and a built-in Skill so agents drive pages via token-efficient `snapshot -i` / `@eN` refs both locally and inside Fly Cloud Sandboxes.
  - When human watch/takeover or anti-iframe external sites are needed, `kipivod` launches a controlled local Chrome CDP instance and streams frames into a Canvas pane via CDP Screencast (sharing protocol concepts with Kipivo's existing Cloud Sandbox browser takeover).
- **Mobile Emulator Pane (`crates/runner/src/emulator/` + `EmulatorPane`)**:
  - Unified `EmulatorBackend`: macOS iOS Simulator (`simctl` + `serve-sim`, MJPEG stream, accessibility tree, hardware keyboard sync) and cross-platform Android AVD (`adb` + `scrcpy-server`, H.264 stream, touch/gestures, APK install, permissions, logcat), exposed via `kipivo emulator ...` for closed-loop agent UI verification.

#### M31: Transparent Bot Homes (`SOUL.md` / `MEMORY.md`), Zero-Deploy SSH Hosts, CLI-First Orchestration & Remote PR Loop

- **Transparent Bot Home Filesystem (`~/.kipivo/bots/<bot-slug>/`)**:
  - Platform-managed files (idempotently regenerated): `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `bot.json`.
  - Human/Bot-owned files (created only when missing, never blindly overwritten): `SOUL.md`, `MEMORY.md`, `memory/<topic>.md`.
  - Uses disk-baseline CAS optimistic locking + atomic temp-file replacement. Local Mode edits disk directly; Cloud/Team Mode syncs bidirectionally with `apps/api` `bots` / `memories` tables while preserving Space RBAC and approval enforcement.
- **Zero-Deployment Remote SSH Hosts (`kipivo ssh` / Single-Binary `kipivod serve`)**:
  - Connect Kipivo Desktop to any user-owned Linux/macOS SSH host by automatically provisioning and starting the single static Rust `kipivod` binary over SSH (`ssh` tunnel / forwarded Unix socket), reusing the exact same local facade, PTY daemon, worktree cockpit, and `.git` watcher so agents keep running while the user's laptop sleeps—without requiring PostgreSQL, Redis, or a Node runtime on the remote box.
- **CLI-First Agent Self-Orchestration (`crates/cli`)**:
  - Upgrade `kipivo` CLI into an LLM-friendly orchestration interface (`kipivo worktree`, `kipivo worker`, `kipivo browser`, `kipivo emulator`, `kipivo bot memory`) returning compact deterministic text / `--json`, bounded by `.kipivo.toml` and workspace approval rules.
- **Promote [RFC-5](backlog-rfcs.md#rfc-5-remote-git-hosting-pr--mr-delivery-github-pr--gitlab-mr--bitbucket--forgejo)**:
  - Remote GitHub/GitLab PR creation using short-lived single-repo installation tokens (`GIT_ASKPASS` in memory only, never over WS) plus one-click routing of failing CI logs and PR review comments back into the originating worktree/agent.

#### M32: Build-Less Declarative TSX Plugin System & Engineering Harness Hardening

- **Declarative TSX Components Plugins (Tauri & Web native, zero Electron dependency)**:
  - `kipivo-plugin.json` manifest (capabilities, engine range, contributed `panels`, `commands`, `themes`, `skills`).
  - Plugins import controlled primitives (`<Stack>`, `<Card>`, `<Text>`, `<Button>`, `<Table>`, `<Input>`, `<Code>`) and `atom` / `derived` state (`persist: 'memory' | 'plugin' | 'workspace'`) from `'kipivo/plugin'`—no raw HTML/CSS or direct DOM access.
  - Executed in an isolated network-less Web Worker, transpiled on the fly via `sucrase` with 2 s timeout circuit breaker, SHA-256 directory integrity checks, and strict `userActivation` checks for external-open / save-as actions. Host renders the pure JSON UI tree using `@kipivo/ui` tokens.
- **Engineering Harness Upgrades**:
  - Add `ast-grep` structural scan gates to `bun run check` (flaky-test patterns, cross-layer leaks);
  - Add `eval:bot-orchestration` fixture-based evaluations for multi-worker CLI orchestration & approval triggers;
  - Add headless component-fixture visual regression snapshots for `@kipivo/workbench`.

---

## 4. Explicit Non-Goals (Scope Guardrails)

To keep Kipivo fast, lightweight on Tauri 2, and focused on high-leverage developer workflows, Wave 7 intentionally excludes:

1. **OS-Wide Computer Use (Global Desktop Mouse/Keyboard Control)**: Cross-platform OS accessibility/screen-recording permissions are fragile and high-friction; `agent-browser` + iOS/Android emulators + CLI cover 95%+ of software engineering loops cleanly.
2. **Full LSP Code Editor Replacing VS Code / Cursor / Zed**: `FilesPane` stays focused on fast repository browsing, syntax-highlighted inspection, inline diff review, and quick edits, paired with one-click opening of any verified worktree in the user's preferred external editor.
3. **Arbitrary Raw HTML `<webview>` Plugin Sandboxes**: Build-less declarative TSX plugins cover sidebar tools, boards, and telemetry panels safely across both Tauri Desktop and Web without carrying Electron browser-partition isolation debt.

---

## 5. Sequencing & Verification Policy

Each milestone executes sequentially on `main` (or short-lived feature branches merged to `main`):

1. Update [ARCHITECTURE.md](../ARCHITECTURE.md), relevant `architecture/*.md`, and [.oxlintrc.json](../.oxlintrc.json) first.
2. Implement with mocked executors / fake PTY / fake CDP / fake emulator adapters in automated tests.
3. Land only when `bun run check` (policy, oxfmt, oxlint, typecheck, knip, bun tests, cargo fmt/clippy/test) is 100% green.
