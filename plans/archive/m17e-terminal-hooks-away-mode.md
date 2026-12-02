# M17E: Terminal Agent Hooks (`Away` Mode), Lock-Screen Quick Approvals & Multi-Account Directory Discovery

> **Execution Order**: Wave 2 · #5 (immediately after M17D).
> **Prerequisites**: M17D is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), `crates/cli/src/`, and `apps/api/src/push.ts` before starting.
>
> **Security & Privacy Guardrails**:
>
> - **Never upload tool output**: Terminal Hooks collect only the tool name, truncated input arguments/diff preview, question/plan text, and project metadata; **never send full terminal output, command stdout, or local environment variables to the control plane**.
> - **Zero plaintext secrets in config**: Hook scripts only invoke the local `kipivo` binary, which reads `0600` local credentials (`~/.kipivo/credentials` or OS keychain); after logout or `runner_token` revocation, hooks bypass transparently without disrupting normal terminal usage.
> - **Fail-open to terminal**: if `Away` mode is off, the control plane is unreachable, or waiting times out, the hook must exit quickly and hand control back to the native terminal; unattended batch invocations (e.g., `claude -p` / non-interactive SDK calls) are detected automatically and passed through immediately.
> - **First-answer wins**: when the user answers directly in the original terminal, the local hook immediately notifies the control plane to mark the corresponding remote approval/question as `resolved_locally`, preventing duplicate actions.
> - Lock-screen quick actions carry only an approval identifier and action enum; the server re-verifies ownership, current `pending` status, and truncation confirmation rules (truncated diffs must never be blind-approved from the lock screen).

## 1. Goals

Let developers keep their natural terminal workflow running Claude Code / Codex / Antigravity CLI inside Ghostty / iTerm2 / VS Code: simply toggle **`Away` mode** on, and permission prompts, multi-choice questions, and plan reviews from local terminals stream in real time to Kipivo Desktop and mobile lock-screen notifications, allowing one-tap remote responses that seamlessly resume the original terminal session.

### Finalized Implementation Decisions

- Gate capabilities by actual host support. Hosts supporting concurrent callbacks preserve the native local approval prompt and close remote cards idempotently with `resolved_locally` if answered locally first. Standard synchronous hooks like Codex CLI wait remotely for a bounded timeout when Away is enabled, then expire/close pending remote cards before returning control to the terminal. Antigravity CLI supports configuration and account-directory discovery only.
- Android uses Expo background notification actions to handle Allow, Go, and Deny. iOS native notification actions require OS authentication, preserving SecureStore lock-screen protection and Expo config plugin compatibility. Truncated approvals or approvals requiring option selections open the full approval screen instead.
- The terminal channel uses a controlled HTTP endpoint with short leases to avoid long-lived hook processes or per-connection polling. WS carries only account profile labels; configuration directories stay strictly local.

### Concurrent Host Integration

For each native interaction, the host generates a UUIDv7 and invokes `kipivo hook-relay --agent <agent> --host-callback`, passing `interactive: true`, `request_id`, and `tool_name` on stdin. Native questions and plans may supply `kind: "agent_question"` with `questions`, or `kind: "plan_review"` with `plan_markdown`. The host keeps its local approval UI open while waiting for a remote decision with `state: "decided"`. If the native prompt receives an answer first, it calls `--host-callback --resolved <request_id>` with the same UUID and ignores subsequent remote results—or adopts the already-claimed remote decision if `state: "remote"` is returned. Terminals or SDKs lacking a trusted interactive signal fall back to native approval. Synchronous hook setups do not use this callback entry point.

Account directories are explicitly registered via `hooks install --agent <agent> --dir <directory>`, with the label derived from the local directory name. The Runner exposes that label to the control plane on its next handshake. Adapters without structured quota metadata omit quota hints. Precise Ghostty window focusing requires version 1.4 or newer with TTY query support plus macOS Automation permission.

## 2. Deliverables (Implementation Details)

### 2.1 Local Agent Hooks Management & `Away` Mode (`crates/cli` + `crates/runner`)

- **CLI commands (`crates/cli/src/hooks.rs`)**:
  - `kipivo hooks install [--agent claude|codex|antigravity|all] [--dir <path>]`:
    - Safely merges hook entries into the target Agent's local config directory (e.g., `~/.claude`, `~/.codex`, `~/.gemini/config`, or custom multi-account directories like `~/.claude-*`, `CODEX_HOME`) while **preserving all existing user settings intact**;
    - Written hook commands point solely to the local `kipivo hook-relay` subcommand with no tokens or plaintext config;
  - `kipivo hooks remove [--agent ...]`: surgically removes Kipivo-injected hook entries and restores the original config losslessly;
  - `kipivo hooks status`: lists integrated Agent config directories, hook health status, and current `Away` toggle state.
- **`Away` mode toggle (`kipivo away on | off | status` + Desktop tray/topbar toggle + control-plane sync)**:
  - `Away` off: hooks from user-launched terminal Agents pass through silently and immediately so native terminal interaction is untouched (note: background Runs dispatched from Kipivo continue using remote approvals regardless of `Away` state);
  - `Away` on: hooks forward terminal Permission / Question / Plan requests to the control plane via local `kipivod` (or a `runner_token`-authenticated control-plane endpoint) and wait for a decision; if answered locally first, the hook listens for local resolution and cancels the pending remote card; unreachable control plane or timeout fails open back to the terminal.

### 2.2 Control-Plane External Terminal Approval Channel (`packages/protocol` + `apps/api` + `packages/blocks`)

- **Schema & protocol (`approvals.ts` + `ws.ts` + `db:generate`)**:
  - Add optional `source: enum ('run' | 'terminal_hook')` (default `'run'`) and `terminalMeta: jsonb?` (e.g., `{ agent, projectName, terminalApp?, sessionLabel? }`, never sensitive env vars or output) to `approvals`;
  - Add `'resolved_locally'` to `approvalStatus` (reported by the Runner when the native terminal answers first);
  - Add controlled `runner_token` HTTP endpoints for terminal hook requests, decision delivery, and local-resolution dismissal (HTTP chosen for this milestone; WS account profile extensions synced to `packages/protocol/fixtures/ws-messages.json` with bidirectional TS/Rust tests).
- **Inbox view & fast keyboard workflow (`packages/blocks/src/console/` + `apps/desktop`)**:
  - Console Activity / Inbox unifies "Run Approvals" and "Terminal Hook Requests" (clearly labeling source Agent, device, and project);
  - Web / Desktop global keyboard shortcuts: `⌘/Ctrl + Enter` approves the top non-truncated request in the inbox; `⌘/Ctrl + 1` and `⌘/Ctrl + 2` switch instantly between Inbox and Tasks;
  - Desktop uses an optional `HostProvider` capability so clicking a terminal-sourced card **focuses the originating Ghostty / iTerm2 / Terminal window in one click** (implemented strictly in the macOS host layer with zero platform branches in `packages/blocks`).

### 2.3 Lock-Screen / Notification-Shade Quick Approvals (`apps/api` + `apps/mobile` + `apps/desktop`)

- **Mobile Actionable Notifications (`apps/mobile/src/notifications.ts`)**:
  - Register Expo Notification Categories:
    - Permission / plan approval notifications include **`Allow / Go`** and **`Deny`** quick action buttons (calling `approvals.decide` in the background without opening the app; truncated diffs or multi-choice questions deep-link directly into the approval card screen instead of blind-approving);
  - Configure Time-Sensitive delivery on iOS and a high-priority approval notification channel on Android.
- **Desktop native notifications**: Tauri desktop notifications likewise support click-to-open and quick approval (guarded by `Away` and OS permissions).

### 2.4 Multi-Account Config Discovery & Local Repo Directory Auto-Scan (`crates/runner` + `crates/cli` + `apps/desktop`)

- **Multi-account Agent directory discovery (`crates/runner/src/probe.rs`)**:
  - Scan user-registered Agent directories (e.g., `~/.claude`, `~/.claude-work`, `CODEX_HOME`), reporting available account profile labels and (when publicly exposed by local CLI/state files without secrets) remaining quota hints to the control plane so users can select an account profile at dispatch time.
- **Local repository directory scan for easy binding**:
  - Add a read-only capability in `crates/runner` / Desktop to scan 1–2 levels under a user-chosen root folder (e.g., `~/Projects`) for Git repositories and display remote status, letting users check off multiple projects in Desktop "Bind Local Repositories" while strictly upholding the security boundary that `local_path` is resolved only locally with `repo_url` verification.

## 3. Acceptance Criteria

1. `ARCHITECTURE.md` is updated with `terminal_hook` approval source, `resolved_locally` status, and Hook privacy boundaries (never reporting output or secrets).
2. Terminal Hook HTTP endpoints pass mock end-to-end tests, and `packages/protocol/fixtures/ws-messages.json` covers account profile handshake and dispatch with bidirectional TS (Zod) and Rust (serde) tests green.
3. `crates/cli` and `crates/runner` unit tests cover:
   - Idempotent write and lossless removal of JSON/TOML configs in `kipivo hooks install / remove / status` (preserving unrelated user fields);
   - Fast fail-open back to terminal for `Away = off`, unreachable control plane, and non-interactive mode (`-p`);
   - Asserting hook payloads never contain sensitive output or `runner_token`;
   - Local repository scanning and multi-account directory discovery unit tests.
4. `apps/api` unit tests cover `terminal_hook` approval creation, remote decision relay, idempotent `resolved_locally` transition, rejection of lock-screen blind approval on truncated diffs, and cross-workspace authorization checks.
5. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
