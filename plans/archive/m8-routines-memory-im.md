# M8: Scheduled Routines, Space-Isolated Memory, and IM Channel Gateway

> Prerequisites: M7 merged into `main` with `bun run check` all green.
> **Core principles**:
>
> - Keep Routines as pure scheduled prompts — **do not build visual drag-and-drop workflow builders**;
> - Strictly isolate Memory by `workspace_id` (Space) — **Memory is context only, never permissions**;
> - Keep all IM channel adapters cohesive inside `apps/api/src/channels/`; do not split out a new backend service.

> **Current scope**: New IM adapters and channel expansions are deferred; near-term acceptance prioritizes native Mobile chat, task dispatch, and push-driven approvals.

## 1. Objective

Give Bots the ability to work proactively on a schedule (Routines), accumulate knowledge across conversations (Memory & Skills), and converse and handle approvals directly inside users' everyday IM channels.

## 2. Deliverables

### 2.1 Routines (Scheduled Recurring Tasks)

- Add `routines` table: `id, workspace_id, bot_id, name, cron, timezone, prompt, mode ('in_chat' | 'alongside'), ends_at?, enabled, next_run_at, last_run_at`.
- Use a low-frequency single-instance scheduler in `apps/api` (guarded by a Redis lock per `AGENTS.md` control-plane periodic task rules) triggering by `next_run_at`:
  - `alongside`: spawns an independent background run on schedule, posting a summary card back to the Bot conversation and pushing a mobile notification on completion;
  - `in_chat`: executes within the current conversation context;
  - Automatically disables after the final execution reaching `ends_at` and posts a notice in the conversation.

### 2.2 Space-Isolated Memory & Skills

- Add `memories` table (`id, workspace_id, bot_id?, scope ('bot' | 'workspace'), content, source_message_id?, created_at`) and `skills` table (`id, workspace_id, name, instructions, created_by_bot_id?`).
- Strict access boundary: automatic recall includes only the Bot's private memories and explicitly shared memories within the same Workspace, never crossing Workspaces; Skills created by a Bot are scoped to the current Workspace by default.
- Explicitly label recalled memories as reference context during prompt assembly; verify via tests that memory content can never bypass approval modes or `block` rules.

### 2.3 IM Channel Gateway (`apps/api/src/channels/`, already implemented)

- Define a lightweight `ChannelAdapter` interface (receiving messages via webhook/polling, sending messages, rendering interactive approval buttons, and handling button callbacks).
- Add `channel_bindings` table mapping external group chats / DMs to `workspace_id` + `bot_id` (requiring explicit user authorization on Web).
- Implement 1 high-value IM adapter first (e.g., Telegram Bot, Feishu/Lark, or Slack — pick one to land):
  - Messages sent in IM write into the same `messages` stream and trigger the Bot/Run;
  - Approval cards render as interactive IM buttons that invoke the exact same approval validation logic, keeping state consistent in real time across all four surfaces.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover: Routine scheduled firing and automatic `ends_at` termination, multi-instance lock preventing duplicate triggers, cross-workspace Memory isolation and non-escalation checks, and IM adapter webhook signature verification plus approval callback idempotency (all using mocked HTTP).
2. Web / Desktop / Mobile can manage a Bot's Routines, inspect/clear Memory, and bind/unbind IM channels.
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
