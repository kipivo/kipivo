# M7: Continuous Bot Conversations, Background Run Cards, and Non-Blocking Approval Policies

> Prerequisites: M6 merged into `main` with `bun run check` all green. Guiding design principles: persistent teammates (one continuous thread), neither work execution nor pending approvals block chatting, and configurable approval policies.

## 1. Objective

While keeping the existing `runs` Proof-of-Work loop fully intact, evolve Kipivo's primary interaction model from "one-off tickets" to **"persistent Bot teammates (continuous conversation) + background Run execution units + non-blocking approval cards"**.

## 2. Deliverables

### 2.1 Data Model and Contracts (`packages/protocol` + `apps/api`)

- Add business tables (application-layer UUIDv7, migrations generated via Drizzle `db:generate`):
  - `bots`: `id, workspace_id, name, role_prompt, runtime_mode ('cloud_pi' | 'runner_executor'), preferred_runner_id?, default_project_id?, default_executor, default_model?, approval_mode ('ask' | 'auto' | 'never'), created_at`
  - `messages`: `id, bot_id, role ('user' | 'assistant' | 'system'), kind ('text' | 'run_card' | 'approval_card' | 'routine_report'), content, run_id?, approval_id?, created_at`
  - `approvals`: `id, workspace_id, bot_id, run_id?, kind ('merge_diff' | 'shell_command' | 'external_action' | 'human_takeover'), payload, status ('pending' | 'approved' | 'rejected' | 'expired'), expires_at?, decided_by?, decided_at?`
  - `approval_rules`: workspace-scoped exact `allow` / `block` rule lists (tools/commands/domains, supporting one-click addition from approval cards).
- Add optional `bot_id` and `message_id` foreign keys to `runs`, preserving compatibility with the existing Project -> Task -> Run view while allowing a Bot to spawn multiple non-blocking background `runs`.
- Approval policy semantics:
  - `ask`: mutating/outbound/merge operations create a `pending` approval card and push SSE + Expo Push notifications;
  - `never`: only constrained by hard `block` rules; everything else proceeds directly;
  - `auto`: reserve a policy evaluation hook (safely falls back to `ask` when no evaluation model is configured — never silently auto-approves).
  - Unattended triggers (such as M8 Routine/Webhook) default to a 30-minute timeout transitioning to `expired` and posting a notice to the conversation.

### 2.2 Dual-Mode Bot Runtime (`apps/api/src/agent/`)

- Define a provider-neutral `BotRuntime` interface allowing each Bot to switch freely between two execution backends:
  1. **`cloud_pi` (cloud brain, built on `pi-agent-core` + `pi-ai`)**: never leak library or model vendor names into control-plane business logic or the frontend; ideal for 24/7 online chat, Routines, IM group chats, and multi-step tool-calling loops (streaming text replies, reading context/attachments, spawning background `runs` onto local/cloud runners), supporting mid-flight steering, tool approval hooks, and stream-interruption retries without replaying committed side effects.
  2. **`runner_executor` (remote dispatch to local desktop AI)**: routes directly over the existing `/ws/runner` reverse connection to an online `preferred_runner_id` (or an available online runner in the same workspace), reusing local subscription Agents already logged in on the user's computer (Claude / Codex / OpenCode / ACP) — **allowing Mobile and Web to drive local desktop AI with zero extra cloud API key setup**; if the target machine is offline, work queues automatically and executes upon reconnect.
- Automated tests strictly use local deterministic mock HTTP model endpoints and `MockExecutor` (per the `AGENTS.md` prohibition against calling real models).

### 2.3 Frontend Chat and Non-Blocking Approval Cards (`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`)

- Add a continuous Bot conversation view on Web / Desktop:
  - Left Bot list + Activity view toggle (surfacing in-progress work and pending approvals);
  - Center continuous message stream: inline live `RunCard` (clicking slides out the full `AgentTimeline` + `DiffReviewPane` on the right) and `ApprovalCard` (Approve / Reject / Add to Allow List);
  - The bottom composer stays active even when pending `ApprovalCard`s or background `Run`s exist — conversation is never blocked.
- Mobile adds matching support for Bot list and Bot creation, selecting an online desktop Runner and its local available executors, chat message stream, and tapping push notifications to jump straight to an approval card for one-tap approve/reject.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover: Bot CRUD, message sending and background Run spawning, all three approval modes and `block` rule precedence, approval timeout to `expired`, and cross-workspace authorization enforcement.
2. Playwright E2E adds 1 Bot conversation golden path: send message spawning a background Run -> send a second message without being blocked -> approval card appears -> one-click approve completes merge.
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
