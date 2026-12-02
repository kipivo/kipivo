# M24: Native Client Highlights, Label-Based Heterogeneous Runner Routing & External Ecosystem

> **Execution Order**: Wave 5 · #1 (immediately after M23; may also be executed independently after M20).
> **Prerequisites**: M17B, M18, and M20 are merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security & Architecture Guardrails**:
>
> - `packages/blocks` continues to forbid direct imports of Tauri / Expo / React Native APIs; all native Desktop/Mobile capabilities must be encapsulated through `HostProvider` or the host app layer.
> - **Preserve the core invariants `1 Project = 1 Repo` and `1 Run = 1 Worktree + 1 headSha`**: this milestone does **not** introduce a model-breaking `project_repos` multi-repo table; cross-repo coordination is handled by M17B Subagents spawning parallel single-repo child Runs.
> - Prompt Links and Share Sheet may only prefill draft inputs—**never auto-execute or auto-merge silently**—preventing malicious links from triggering execution (Prompt Injection / CSRF).
> - Before modifying Runner WS protocol fields (`capabilities.labels`), update [ARCHITECTURE.md](../../ARCHITECTURE.md) first, sync `packages/protocol/fixtures/ws-messages.json`, and pass bidirectional TS (Zod) + Rust (serde) contract tests.

## 1. Goals

Polish truly native differentiators on Desktop and Mobile while completing heterogeneous multi-machine label routing, bidirectional Issue tracker sync, and a curated one-click Connector directory.

## 2. Deliverables (Implementation Details)

### 2.1 Desktop Floating Quick-Dispatch Bar & Prompt Links (`apps/desktop` + `apps/web` + `packages/blocks`)

- **Spotlight-style floating dispatch bar (Tauri 2)**:
  - Register a standalone borderless floating window + configurable global shortcut (default `Cmd/Ctrl + Shift + K`) in `apps/desktop/src-tauri`;
  - Support one-click attachment of clipboard text/stack traces or screenshots to dispatch directly to a target Project or Bot;
  - Surface pending approval Runs (with check status badges) directly in the system tray menu with quick jump links.
- **Prompt Links**:
  - System-generated links use `kipivo://prompt?project=<project-uuid>&text=<encoded>` (Desktop) and `https://<host>/dispatch?project=<project-uuid>&text=<encoded>` (Web);
  - Hand-written slug links must include `workspace=<workspace-uuid>`. Slugs are derived from `projects.name` within that workspace and require an unambiguous unique match; missing matches, ambiguities, and cross-workspace access are rejected. Web displays an invalid-link notice for parseable links exceeding application length limits;
  - Opening a link selects the target project and **only prefills** the dispatch composer awaiting explicit user confirmation (never auto-submitting), making it safe to embed in team runbooks, PR templates, and monitoring alerts.

### 2.2 Mobile Native Experience Enhancements (Android-First, Progressive iOS) (`apps/mobile` + `apps/api`)

- **Android persistent ongoing progress notification**:
  - As a Run progresses through `queued → running → awaiting_review`, display the active stage and elapsed time in a native ongoing notification, with one tap jumping straight to Diff review once ready (iOS Live Activities are tracked in [backlog-rfcs.md](../backlog-rfcs.md) as needed).
- **OS Share Sheet integration**:
  - Wire Android Intent Filter (`ACTION_SEND` for text/images, with iOS Share Extension config reserved): when viewing an error screenshot or link in a browser, GitHub app, Slack, or gallery, tap "Share to Kipivo" to prefill a `/dispatch` draft (never auto-submitting).
- **Poor-network / offline drafts & cached Diffs**:
  - Persist recently viewed task details and Diff artifacts locally so users can continue reading and drafting dispatches or rejection feedback while offline/commuting, prompting one-tap sync once connectivity returns.

### 2.3 Runner Labels & Heterogeneous Routing (`packages/protocol` + `apps/api` + `crates/runner` + `crates/cli` + `packages/blocks`)

- **Protocol & schema (`db:generate`)**:
  - Add `labels: text[]` (default `'{}'`) to `runners`, and optional `required_labels: text[]` to `projects` / `bots` / `tasks`;
  - Support `kipivo daemon --label macos-ios --label gpu` (or reading labels from local config) in `crates/cli`, reporting them in `hello.capabilities.labels` (validating length and allowed charset; sync `fixtures/ws-messages.json`);
  - Control-plane scheduler verifies an online Runner's `labels` contain all `required_labels` (`required_labels <@ runner.labels`) before allowing it to claim a Run.

### 2.4 Bidirectional Issue Tracker Sync & Curated Connector Directory (`apps/api` + `packages/blocks`)

- **Bidirectional Issue tracker sync (GitHub Issues / Linear / Jira)**:
  - Add `issue_links` table: `id, workspace_id, project_id, provider ('github' | 'linear' | 'jira'), external_id, external_url, task_id, sync_status, updated_at`;
  - Applying an agreed label (e.g., `kipivo`) to an external Issue auto-creates and dispatches a Task via M18 Webhooks while preserving signature verification, replay protection, and isolated execution requirements;
  - Only a Workspace `owner` may enable comment-back per project (off by default). Maintainers may disable a trigger, but only a Workspace `owner` can re-enable a trigger configured with comment-back. Once a Run reaches `awaiting_review` / `completed`, comment-back uses a fixed server template containing only Run status, check summary, Kipivo link, and an idempotency marker—prohibiting free-form model text, code Diffs, private context, and credentials;
  - Closing or transitioning external issues is confirmed by the user during manual merge and executes only after the Run reaches `merged`. Sync pauses if remote status was changed manually. Outbound calls use `integrationFetch` and deduplicate via self-markers, event IDs, and write-back keys.
- **Curated Connector / Skill one-click directory**:
  - Embed a curated template catalog in Settings / Integrations (Sentry, Linear, Notion, GitHub, read-only Postgres MCP, etc.) with guided forms and minimal required fields to lower onboarding friction.

### 2.5 Companion Ecosystem Convention (Outside Main Monorepo)

- Lightweight IDE extensions (VS Code / Cursor / Zed) live in a separate repository `kipivo/kipivo-ide`, reusing `@kipivo/protocol`, `/rpc` + SSE, and `kipivo://prompt` without polluting the main monorepo build graph.

## 3. Acceptance Criteria

1. `ARCHITECTURE.md` is updated with the `hello.capabilities.labels` protocol field.
2. Bidirectional `fixtures/ws-messages.json` contract tests in `packages/protocol` and `crates/runner` cover `capabilities.labels`.
3. `apps/api` unit tests cover:
   - Runner label-based scheduling (online Runners missing required labels are skipped; empty label requirements preserve prior behavior);
   - Bidirectional Issue sync (label creates task → summary comment-back → close on merge, SSRF blocking, and loop-free idempotency on self-authored comment events);
   - Prompt Link parameter validation (invalid/cross-workspace projects rejected; never auto-submitted).
4. `apps/desktop`: `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
5. `apps/mobile`: `bun --filter @kipivo/mobile typecheck`, `npx expo-doctor`, offline draft queue unit tests, and Android Metro export pass.
6. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are completely green.
