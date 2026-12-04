# M28: Split-Pane Workbench Cockpit & Local-First Dual-Mode Runtime

> **Execution Order**: Wave 7 · Milestone 1 (first milestone of [Wave 7: Local-First Agent IDE Evolution](wave-7-agent-ide-roadmap.md), ahead of `M29` Rust PTY & Chat/Terminal switching and public Beta `R1–R4`).
> **Prerequisites**: `M0 – M27` are merged into `main` and `bun run check` is green. Read [AGENTS.md](../AGENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md), and [architecture/local-security-and-merge.md](../architecture/local-security-and-merge.md) before starting.
>
> **Architecture & Security Guardrails**:
>
> - Update [ARCHITECTURE.md](../ARCHITECTURE.md), [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md), and [.oxlintrc.json](../.oxlintrc.json) **before or alongside** creating `packages/workbench`.
> - `packages/workbench` belongs strictly to the **Web-only rendering layer** (consumed by both `apps/web` and `apps/desktop`; forbidden in `apps/mobile`, `docs`, and public Web routes `(marketing)`, `(docs)`, `(auth)`, `landing.tsx`).
> - `packages/workbench` must obtain all native/local capabilities through `HostProvider`—never import `@tauri-apps/**` and never branch on `if (isDesktop)`.
> - Local-first `kipivod` storage and local API endpoints are strictly bound to local loopback / `0600` Unix socket with a local session secret; cloud `run.start` contracts and `transitionRun()` invariants remain untouched.
> - Raw HTML `<select>` remains prohibited; reuse `@kipivo/ui` `Select` / `DropdownMenu` primitives and Airy Precision tokens from [DESIGN.md](../DESIGN.md).
> - Automated tests must never call real LLMs or real coding agents—use fake local runners, in-memory SQLite, and deterministic clocks. `bun run check` must remain 100% green.

---

## 1. Goals

Transform Kipivo Desktop (and the Web console workbench) from a fixed 4-Tab cloud console into a **zero-config, local-first, split-pane Agent IDE cockpit** while preserving seamless compatibility with Cloud/Team workspaces:

1. **Decoupled Split-Pane Layout Engine (`@kipivo/workbench`)**: Replace rigid single-pane console views with a recursive binary split tree (`SplitNode` + `TabGroupNode`) where pane state is keyed by flat `entityId` / `paneKey`, allowing arbitrary drag-and-drop splits without dropping active sessions or unsent drafts.
2. **Multi-Worktree Cockpit Sidebar & Quick Jump (`Cmd+K`)**: Present `Local Repos` and `Cloud Workspaces` in one unified cockpit showing live per-worktree status (`running`, `needs_you`, `awaiting_review`, dirty/changed file counts) and one-click worktree spawning.
3. **Local-First Dual-Mode Runtime (`crates/runner` · `kipivod`)**: Enable Desktop to launch straight into local Git repositories and local folders backed by embedded SQLite (`~/.kipivo/local.db`) and a local `kipivod` API facade—requiring **zero login, zero Postgres, and zero Redis**—while letting users connect to a Cloud/Team Workspace at any time without losing local projects or layouts.
4. **Native File & Shallow `.git` Watcher (`crates/runner`)**: Replace polling for local git status/changed files with a coalesced Rust `notify` watcher that monitors `.git` metadata shallowly (`HEAD`, `index`, `refs`) and avoids walking ignored build directories.

---

## 2. Deliverables (Implementation Details)

### 2.1 Architecture, Lint Boundaries & Package Scaffolding

- **Create `packages/workbench` (`@kipivo/workbench`)**:
  - Layer: **Web-only rendering layer** (2 real consumers: `apps/web` and `apps/desktop`).
  - Allowed `@kipivo/*` dependencies: `@kipivo/chat`, `@kipivo/blocks`, `@kipivo/diff`, `@kipivo/ui`, `@kipivo/i18n`, `@kipivo/client`, `@kipivo/protocol`.
  - Forbidden in: `apps/mobile`, `docs`, `packages/{protocol,client,i18n,ui,diff,blocks,chat,db,env,agent-runtime}`, and public Web routes.
- **Update [ARCHITECTURE.md](../ARCHITECTURE.md), [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md), [.oxlintrc.json](../.oxlintrc.json), `knip.json`, and Tailwind v4 `@source` directives (`apps/web/src/app.css`, `apps/desktop/src/app.css`)** in lockstep.

### 2.2 Split-Pane Data Model & Workbench Engine (`packages/workbench`)

- **Pure Layout State Model (`packages/workbench/src/layout/`)**:
  - Define immutable layout tree types (serializable JSON, versioned schema for persistence):
    - `WorkbenchLayoutRoot`: keyed per execution host / workspace scope (`local:<repoId>:<worktreeId>` or `cloud:<workspaceId>`).
    - `SplitNode`: `{ kind: "split", id, direction: "horizontal" | "vertical", ratio: number, first: LayoutNode, second: LayoutNode }`.
    - `TabGroupNode`: `{ kind: "group", id, tabs: WorkbenchTab[], activeTabId: string | null }`.
    - `WorkbenchTab`: `{ id, entityId, paneType: "chat" | "diff" | "files" | "activity" | "settings", title, customTitle?, isPinned?, isPreview?, badge? }`.
  - **Flat Entity State Store**: Store pane-local runtime metadata (drafts, scroll anchors, open file cursor, pending tombstones) keyed by `entityId` outside the tree so moving a tab across groups or splitting a group never resets component state.
  - **Layout Commands & Invariants**: pure reducer functions (`openTab`, `closeTab`, `splitGroup`, `moveTab`, `resizeSplit`, `focusPane`, `pruneEmptyGroups`) with unit tests verifying round-trip serialization, no orphan empty splits, and tombstone protection against stale async re-opens.
- **Interactive UI Components (`packages/workbench/src/components/`)**:
  - `WorkbenchSplitTree`: recursive renderer with accessible drag-resize dividers (`pane-resize`) and focused-group visual indicator adhering to [DESIGN.md](../DESIGN.md).
  - `TabGroupPanel` & `TabDragOverlay`: drag tabs to reorder within a group or drop onto top/bottom/left/right edge zones of any group to create a new split.
  - **First-Class Pane Adapters**:
    - `ChatPane` wrapping `@kipivo/chat`;
    - `DiffPane` wrapping `@kipivo/diff` (supporting docked right-pane live review alongside active Chat/Worktree panes, preserving existing `M17B`/`M17C` inline diff comments, AI Pre-Review highlights, and one-click conflict resolution);
    - `FilesPane` lightweight repository file tree + syntax-highlighted viewer (using `HostProvider` local read API in Local Mode or workspace `/files` API in Cloud Mode);
    - `ActivityPane` wrapping existing workspace activity/approval inbox.
  - **Global Quick Jump (`Cmd+K` / `Ctrl+K`)**: fuzzy search across all repos, worktrees, open tabs, and recent files/runs.

### 2.3 Multi-Worktree Cockpit Sidebar, Setup Bootstrap & Port Discovery (`packages/workbench` + `crates/runner`)

- **Unified Cockpit Sidebar**:
  - Top-level sections: `Local` (always available on Desktop without signing in) and `Cloud Workspaces` (populated when authenticated; displays a subtle non-blocking "Sign in to sync Mobile, IM & Team" entry when signed out).
  - Under each Git repository: list main checkout + active isolated worktrees (`~/.kipivo/worktrees/...`), each with live status dot (`idle`, `running`, `needs_you`, `awaiting_review`), branch name, changed-file count, and active listening port pills.
  - Actions: `+ New Worktree` (branch picker + optional immediate agent launch), open in external editor/file manager (via existing `HostProvider`), archive/clean up finished worktree (refusing removal if an active run is attached).
- **Controlled Worktree Environment Setup (`.kipivo.toml` `[worktree.setup]`)**:
  - Strictly read from `base_sha` before any agent executes (matching Kipivo's existing `.kipivo.toml` local security boundary):
    - `copy_ignored`: allowlist of relative paths/globs (e.g., `.env.local`, `.env`) copied from the verified bound main checkout into the new worktree, rejecting `..` traversal, absolute paths, and escaping symlinks;
    - `commands`: bounded bootstrap commands (e.g., `bun install --frozen-lockfile`) executed with an explicit timeout and process-group kill on cancel/timeout;
    - Deterministic `KIPIVO_WORKTREE_INDEX` and `KIPIVO_PORT_OFFSET` environment variables assigned per active worktree so parallel dev servers avoid port collisions.
- **Live Worktree Listening-Port & Process Strip**:
  - `kipivod` periodically inspects active child/worktree listening TCP ports (low-frequency, bounded per active worktree, never scanning unrelated system processes) and exposes them over the local WS as `ports.changed`, enabling one-click browser open (and direct `PreviewPane` launch in `M30`) or port termination.

### 2.4 Local-First `kipivod` Runtime & SQLite Store (`crates/runner`)

- **Local Persistence (`crates/runner/src/local_store/`)**:
  - Add `rusqlite` (bundled SQLite with WAL mode) storing `~/.kipivo/local.db` with versioned schema migrations:
    - `local_repos` (`id`, `kind: git | directory`, `local_path`, `name`, `default_branch`, `linked_cloud_project_id?`);
    - `local_worktrees` (`id`, `repo_id`, `path`, `branch`, `base_sha`, `status`, `created_at`);
    - `local_threads` & `local_messages` (local Bot/Agent conversations and run cards before or without cloud sync);
    - `workbench_layouts` (persisted split-pane JSON per scope).
- **Local Authenticated IPC / Loopback Facade (`crates/runner/src/local_api/`)**:
  - Expose a local-only HTTP + WebSocket server bound strictly to `127.0.0.1` (ephemeral port written to `0600` `~/.kipivo/local-api.json` with a per-boot random Bearer token) or Unix domain socket.
  - Endpoints cover: repo/folder picker registration, worktree CRUD, local file tree & bounded file reads (strictly canonicalized inside verified bound repo/worktree paths—rejecting path traversal & symlinks escaping the root), git status/diff reads, local layout save/load, and local ACP run dispatch + streaming events.
  - **Zero Remote Exposure**: Never binds `0.0.0.0`; rejects requests missing the per-boot local token or matching disallowed `Origin` headers.
- **Shallow `.git` & Workspace Watcher (`crates/runner/src/watcher/`)**:
  - Add `notify` crate with 50 ms debounce/coalescing and path-string ignore filters (`.git/objects`, `node_modules`, `target`, `dist`, `.turbo`, etc.) before `stat()`.
  - Shallow `.git` allowlist watching `HEAD`, `index`, `logs/HEAD`, and `refs/heads/*` to push `git.changed` and `fs.changed` invalidation events over the local WS to the workbench sidebar and Diff pane.

### 2.5 Dual-Mode Client Integration (`apps/desktop`, `apps/web`, `packages/blocks`)

- **Extend `HostProvider` (`packages/blocks`)**:
  - Add optional platform-neutral `localWorkbench` capability interface (absent on Web, supplied by Tauri native bridge on Desktop) so `@kipivo/workbench` never branches on platform identity.
- **Desktop Entry Flow (`apps/desktop`)**:
  - Implement Phase 2 of [plans/wave-7-homepage-redesign.md](wave-7-homepage-redesign.md#3-phase-2-deliverables--in-app-workbench-home-kipivoworkbench-appsdesktop-appsweb) (`WorkbenchHomePane` and the four `/console` entry states: active layout restore, home launcher, first-run zero-repo onboarding, and Web cloud console).
  - Remove the hard redirect to `/sign-in` on first Desktop launch: Desktop boots directly into `/console` in **Local Mode** backed by `kipivod`'s local facade; Tauri native code resolves the `0600` local API token and hands only scoped RPC calls to the WebView.
  - Signing into Kipivo Cloud attaches the existing session alongside Local Mode (and lets users promote/bind any local repo into a Cloud Workspace with one click).
- **Web Console Compatibility (`apps/web`)**:
  - Web console routes (`/console/workspaces/$workspaceId/...`) adopt `@kipivo/workbench`'s split-pane layout for Cloud Workspaces while keeping all legacy bookmark redirects and public bundle isolation intact.

---

## 3. Acceptance Criteria (Definition of Done)

1. **Zero-Server Cold Start (Desktop)**: With PostgreSQL, Redis, and `apps/api` completely stopped and no logged-in account, launching `apps/desktop` boots directly into the workbench, allows binding a local Git repo or folder, creating 2+ parallel worktrees, opening files/diffs, and running a local mock/ACP session.
2. **Split-Pane Stability**: Dragging tabs between horizontal/vertical split groups preserves unsent chat drafts, active diff scroll positions, and layout persistence across app restarts.
3. **Path Containment & Worktree Setup Security**: Automated Rust tests verify that local file read/watch APIs and `.kipivo.toml` `[worktree.setup]` `copy_ignored` reject `..` traversal, absolute paths, escaping symlinks, and missing/invalid local Bearer tokens, enforce setup timeouts with process-group termination, and keep cloud `run.start` protocol fixtures unchanged.
4. **Live File/Git & Port Invalidation**: Modifying a file, switching branches, or starting a dev server inside a watched worktree updates sidebar badges, listening port pills, and the docked Diff pane within 500 ms without polling.
5. **Dual-Mode Cloud Interop**: Signing into a Cloud Workspace inside Desktop displays both `Local` and `Cloud Workspaces` cleanly, with existing approvals, IM, Mobile, and Cloud Sandbox workflows unaffected.
6. **Quality Gate**: `bun run check` (including `policy`, `format:check`, `lint`, `typecheck`, `knip`, `test`, `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`) and production builds (`apps/web`, `apps/desktop`, `apps/api`) pass 100% green.
