# M23: User Usage Dashboard, Controlled Internal Ops Console (`/ops`) & `evlog` / PostHog Observability

> **Execution Order**: Wave 4 · #4 (immediately after M22).
> **Prerequisites**: M22 is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
> _(Note: local `kipivod` rolling logs and `kipivo doctor / logs` were already delivered early in M16C and are not duplicated here.)_
>
> **Security & Privacy Guardrails**:
>
> - **Ops privileges are granted strictly via the `KIPIVO_OPS_ADMIN_EMAILS` environment variable**: never expose an in-app API to add or promote ops admins; neither the first registered user nor a Workspace `owner` receives ops privileges automatically.
> - **Minimal data visibility**: the internal ops console **must never display private user conversation bodies, private Memory, code Diff contents, or plaintext BYOK/MCP credentials**—only metadata, health status, and aggregate usage.
> - Every ops write action requires a mandatory reason and writes to an append-only `ops_audit_logs` table.
> - All external telemetry (PostHog / OTLP drain / SLO alert webhooks) is opt-in via environment variables; when unconfigured, it stays completely silent with zero outbound requests.

## 1. Goals

Deliver full-dimensional user usage visibility, budget alerts, a strongly audited `/ops` internal operations console for long-term platform governance, plus full-stack structured logging (`evlog`) and optional error telemetry.

## 2. Deliverables (Implementation Details)

### 2.1 User-Facing Usage Monitoring & Budget Alerts (`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`)

- **Usage aggregation queries** (strictly isolated by M21A Workspace permissions):
  - Aggregate across daily / weekly / monthly windows;
  - Break down by **Bot, model, member, and resource type (Input / Output / Cache / Reasoning tokens, Sandbox duration, storage)**;
  - Support streaming export of standardized reconciliation CSVs (strictly escaping fields starting with `=`, `+`, `-`, `@` to prevent spreadsheet formula injection).
- **Budget threshold alerts**:
  - When account or Workspace usage hits **80%** (warning) and **100%** (circuit breaker) of daily/monthly budgets or Credit balance, send deduplicated alerts (to the M20 in-app notification center + Mobile Expo Push, firing at most once per period per threshold to avoid alert storms).
- **Frontend dashboard**:
  - Web / Desktop Settings (or standalone `/usage` view) shows trend charts, breakdown tables, plan quota progress bars, and CSV export;
  - Mobile "Me" displays today's / this month's tokens, cost, and quota utilization.

### 2.2 Controlled Internal Ops Console (`/ops`, visible only to `KIPIVO_OPS_ADMIN_EMAILS`)

- **Schema (`db:generate`)**:
  - Add `ops_audit_logs`: `id, actor_user_id, actor_email, action, target_kind, target_id, reason, metadata (jsonb), created_at`;
  - Add `frozen_at: timestamptz?` to `user` (freezing immediately revokes all sessions and active Runner connections, and rejects subsequent RPC/WS requests with `403`);
  - Add nullable `runners.registered_by_user_id` referencing `user.id` (`ON DELETE SET NULL`), recorded on every newly registered local Runner;
  - Freezing an account revokes all Runners in its personal workspace, all local Runners registered by that user across workspaces, and legacy local Runners with unknown ownership (`kind = 'local'` and `registered_by_user_id IS NULL`) in team workspaces where the user is an `owner` or `maintainer`. Revoked devices disconnect immediately, with affected `runnerIds` logged in audit metadata;
  - Team workspaces where the user is only a `member` do not have legacy local Runners quarantined, and shared team Sandboxes are not destroyed. Unfreezing does not automatically restore revoked Runner tokens; an unfrozen `owner` or `maintainer` must re-register them.
- **Account & Workspace governance (`/ops/accounts`)**:
  - Search by email / User ID / Workspace ID (returning metadata only: status, plan, Credit balance, online Runner count, recent Run failure rate, signup and last-active timestamps);
  - Audited write actions (each requiring a reason logged to `ops_audit_logs`): freeze/unfreeze account, bounded manual Credit grant/clawback (guarded by per-operation and monthly hard caps), force-terminate runaway Runs, or pause error-looping Routines.
- **Platform-wide monitoring & audit (`/ops/overview`, `/ops/audit`)**:
  - Global aggregates: daily/monthly token throughput, hosted cost vs. Credits burned, per-model/provider failure rate and P95 latency, online `local`/`sandbox` Runner totals, 429 rate-limit hotspots, and Webhook failure counts;
  - Audit log viewer filtering `ops_audit_logs` by actor, target, and time range.

### 2.3 Full-Stack Structured Logging (`evlog`), PostHog Error Reporting & Proactive SLO Alerts (`apps/api` + `apps/web` + `apps/desktop` + `apps/mobile`)

- **`evlog` Wide Events structured logging (`apps/api` + `apps/web` Nitro)**:
  - Emit a single context-rich Wide Event per request lifecycle (`request_id`, `trace_id`, `route`, `status`, `duration_ms`, `workspace_id`, `run_id`, `error_code`) spanning client → `apps/api` → `/ws/runner`;
  - Mandatory redaction filter: never log Cookies, `Authorization` headers, BYOK/MCP secrets, private prompts, private Memory, or code Diff bodies;
  - Support optional `evlog` drains (PostHog / OTLP); default to stdout JSON only when unconfigured.
- **Optional PostHog error & telemetry reporting**:
  - Enabled when `POSTHOG_API_KEY` + `POSTHOG_HOST` are configured; completely silent otherwise;
  - Covers redacted 5xx errors and key lifecycle events in `apps/api`, plus redacted crash stacks and version metadata in `apps/web`, `apps/desktop` (including Tauri Rust panic hook), and `apps/mobile`; expose a diagnostics opt-out toggle in Settings.
- **Proactive SLO alerting**:
  - Support ops alert webhooks (Telegram / Slack / Feishu / Generic) with cooldown deduplication when 5xx error rates spike, Postgres/Redis health checks fail, upstream models fail consecutively, or push delivery fails broadly.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - Non-`KIPIVO_OPS_ADMIN_EMAILS` users receiving `403` on every `/ops` endpoint;
   - Asserting ops responses contain no private message bodies, Diffs, or plaintext secrets;
   - Freezing an account immediately revoking sessions and rejecting subsequent RPC/WS requests;
   - Rejecting ops Credit grants exceeding per-action caps, and persisting `ops_audit_logs` on all write actions;
   - Same-period deduplication for 80% / 100% budget alerts and formula-injection escaping in CSV exports;
   - `evlog` Wide Event redaction, PostHog drain and alert webhook triggering with cooldown deduplication against mock HTTP, and zero outbound requests when unconfigured.
2. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
