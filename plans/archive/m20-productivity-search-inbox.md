# M20: Daily Productivity Polish (Full-Text Search, Notification Center, Bot Templates, Advanced Routines, Snippets & Backup/Export)

> **Execution Order**: Wave 3 · #4 (immediately after M19B).
> **Prerequisites**: M19B is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security & Boundary Guardrails**:
>
> - Full-text search and data exports are strictly authorized and isolated by `workspace_id`; never leak data across workspaces.
> - Bot template exports and Workspace data exports **must never include any secrets, credentials, private tokens, or sensitive system fields**.
> - Do not introduce a separate search engine (Elasticsearch / Meilisearch); use native PostgreSQL `tsvector` / `pg_trgm` indexes directly.
> - **Avoid duplicate columns**: `routines` in `apps/api/src/db/schema/bots.ts` **already has** `mode ('in_chat' | 'alongside')` and `ends_at`; add only unimplemented fields in this milestone and never recreate existing ones.
> - **Environment variable alignment**: the master key rotation script must use `KIPIVO_CREDENTIALS_SECRET` as defined in [`ARCHITECTURE.md`](../../ARCHITECTURE.md) (with legacy fallback to `BETTER_AUTH_SECRET`); do not invent new variable names.

## 1. Goals

Deliver the everyday productivity glue needed for sustained solo and small-team usage: workspace-wide search, in-app notification center with quiet hours, out-of-the-box Bot templates, noise-free scheduled routines, mobile-friendly `/` prompt snippets, console pinning/snoozing/keyboard flows, and full data export plus master-key rotation.

## 2. Deliverables (Implementation Details)

### 2.1 Global Full-Text Search (`packages/protocol` + `apps/api` + `packages/blocks`)

- **Database indexes (Drizzle `db:generate`)**: enable `pg_trgm` and create PostgreSQL GIN indexes on `messages.content`, `tasks.title`, `tasks.prompt`, `runs.summary`, and `memories.content` (supporting both English and CJK substring/token matching).
- **oRPC endpoint**: `search.query({ workspaceId, q, kinds?: ('message' | 'task' | 'run' | 'memory')[], limit? })` returning truncated highlighted snippets and target navigation routes.
- **Frontend integration**: wire directly into the existing `Cmd+K` / `Ctrl+K` command palette (`packages/blocks/src/workspace-command.tsx`) for live search across conversation history, tasks, Runs, and Memory with Enter-to-jump navigation.

### 2.2 In-App Notification Center & Quiet Hours (`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`)

- **Schema (`db:generate`)**:
  - Add table `notifications`: `id, user_id, workspace_id, kind ('approval_pending' | 'run_completed' | 'run_failed' | 'routine_report' | 'budget_alert'), title, body, target_path, read_at?, created_at` (indexed on `(user_id, workspace_id, created_at)`);
  - Add quiet-hours columns to `user_preferences` (`apps/api/src/db/schema/settings.ts`): `quiet_hours_start: text?` (`HH:MM`), `quiet_hours_end: text?`, `quiet_timezone: text?`.
- **oRPC & push integration**:
  - Add `notifications.list`, `notifications.markRead`, and `notifications.markAllRead`; invalidate unread counts via existing `workspace:<id>` SSE upon persistence;
  - Check quiet hours in `apps/api/src/push.ts` before sending routine Mobile Push notifications: during quiet hours, write only to the in-app inbox and silence non-urgent pushes.
- **UI**: add a notification bell (unread badge + popover inbox + mark-all-read) in the Web / Desktop sidebar/topbar; add quiet-hours configuration to Mobile "Me" preferences.

### 2.3 Bot Template Library & Config Import/Export (`packages/protocol` + `packages/blocks`)

- Ship 4–6 built-in bilingual (English/Chinese) out-of-the-box Bot templates (such as "Code Reviewer", "Bug Hunter & Fixer", "Daily Digest Inspector", "Frontend UI Auditor") selectable and customizable when creating a new Bot.
- Support exporting any Bot's pure configuration (`schemaVersion: 1`: `name`, `rolePrompt`, `runtimeMode`, `defaultExecutor`, `approvalMode`, linked Skill names) as JSON and validating imports to create a new Bot (**strictly stripping credentials, private Memory, chat logs, and bound Runner/Project IDs**).

### 2.4 Advanced Routines, `/` Prompt Snippets & Console Productivity (`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`)

- **Incremental Routine refinements (reusing existing `mode` and `endsAt`)**:
  - Add only `only_notify_on_change: boolean` (default `false`) to `routines`;
  - In `in_chat` mode, when a prior conversation/Run on the same Bot has been blocked for over 5 minutes, defer automatically or post a notice to avoid concurrent collisions;
  - When `only_notify_on_change = true`, silently archive routine results that show no meaningful change or anomaly without emitting push notifications or unread badges;
  - Automatically set `enabled = false` and write a completion summary after the final trigger reaching `ends_at`.
- **Custom `/` Prompt Snippets**:
  - Add table `prompt_snippets`: `id, workspace_id, user_id, slug, title, template, scope ('personal' | 'workspace'), created_at` (`slug` unique within scope);
  - oRPC: `snippets.list` / `create` / `update` / `remove`;
  - Typing `/` in Web / Desktop / Mobile chat and dispatch inputs opens autocomplete (with built-in defaults like `/fix-ci`, `/add-tests`, `/review-security`), sharply cutting typing effort on mobile.
- **Thread pinning / snoozing & keyboard shortcuts**:
  - Add `pinned_at: timestamptz?` and `snoozed_until: timestamptz?` to `bots`, enabling pinned ordering, snooze collapsing, and one-click Activity switching in the sidebar;
  - Add optional project-level overrides to `projects`: `default_model`, `default_approval_mode`;
  - Add review-screen keyboard shortcuts on Web / Desktop (`j/k` switch files, `c` add inline comment, `a` approve, `r` reject—automatically disabled while an input is focused).

### 2.5 One-Click Data Export, CLI Backup & Master Key Rotation (`apps/api` + `crates/cli` + `scripts/` + `packages/blocks`)

- Add `workspaces.export` (or authenticated streaming download endpoint `GET /api/workspaces/:workspaceId/export`) streaming a human-readable workspace archive (ZIP/JSON: Bot configs, conversation Markdown, Memory, Skills, recent usage CSV—**strictly excluding all encrypted secrets, OAuth tokens, and `runner_tokens`**).
- Add `kipivo backup export` to `crates/cli`. Each export requires explicit same-origin browser confirmation by the Workspace owner, upon which the control plane issues a short-lived, workspace-scoped, single-use export grant. Existing `runner_token` permissions stay unchanged. The CLI writes the archive with `0600` permissions on Unix;
- Workspace export uses a field allowlist to exclude all system credentials, ciphertexts, OAuth tokens, `runner_tokens`, and Webhook secrets. Free-text bodies are preserved while redacting recognizable Bearer tokens, API keys, tokens, and PEM private keys; the archive manifest reminds users to safeguard any personal secrets they may have manually pasted into text;
- Add `scripts/rotate-encryption-key.ts` (reading `OLD_KIPIVO_CREDENTIALS_SECRET` and `NEW_KIPIVO_CREDENTIALS_SECRET` to re-encrypt all ciphertexts in `provider_credentials`, `mcp_servers`, and `webhook_triggers` inside a transaction) and document the rotation procedure.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - Cross-workspace search isolation and English/Chinese keyword matching;
   - Notification listing/mark-read and quiet-hours push suppression (including overnight midnight-crossing windows);
   - Routine `only_notify_on_change` silent archival and `ends_at` auto-disable;
   - `prompt_snippets` scope isolation and duplicate-slug conflict checks;
   - Workspace export stream integrity and zero-secret assertions;
   - `rotate-encryption-key.ts` decrypt consistency before and after re-encryption across all encrypted tables.
2. `packages/blocks` unit tests cover stripping sensitive fields during Bot config export and validating imports.
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
