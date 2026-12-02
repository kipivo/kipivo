# M18: Event-Driven Webhooks & Reverse MCP Server (OAuth 2.1)

> **Execution Order**: Wave 3 · #1 (immediately after M17E).
> **Prerequisites**: M17E is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security Guardrails**:
>
> - All inbound webhooks must validate platform signatures with constant-time comparison (`timingSafeEqual`) and enforce replay protection via delivery ID; failed verification must always return `401`.
> - Unattended Runs triggered by webhooks (`dispatch_source: 'webhook'`) receive only explicitly tagged untrusted external context, excluding private user settings, Memory, and conversation history. Only Runners with verifiable isolation capabilities may execute automatically and produce Diffs and check results inside isolated Worktrees. Merges and external side effects require human approval, expiring to `expired` after 30 minutes pending.
> - The reverse MCP Server must require explicit OAuth 2.1 authorization (including an `/oauth/consent` page), scoped strictly to the authorized Workspace and minimal scopes; **destructive actions such as merge/delete must never be exposed directly via external MCP**.
> - Generate all Drizzle schema migrations via `bun --filter @kipivo/api db:generate`; never hand-write migration snapshots.

## 1. Goals

Elevate Kipivo from "manual human dispatch" to an "event-driven autonomous worker + two-way open platform": automatically investigate external events from GitHub / Sentry and produce fix Diffs, while also acting as a standard MCP Server callable safely by external IDEs and Agents.

## 2. Deliverables (Implementation Details)

### 2.1 Inbound Event-Driven Webhooks (`packages/protocol` + `apps/api` + `packages/blocks` + `infra/`)

- **Schema (`apps/api/src/db/schema/`, migration via `db:generate`)**:
  - Extend the `bot_dispatch_source` enum in `apps/api/src/db/schema/runs.ts` from `['user', 'external', 'routine']` to `['user', 'external', 'routine', 'webhook']`;
  - Add `webhook_triggers`: `id, workspace_id, bot_id, provider ('github' | 'sentry' | 'generic'), encrypted_secret, secret_hint, event_filter (jsonb), prompt_template, enabled, created_at` (encrypting secrets with existing `KIPIVO_CREDENTIALS_SECRET` AES-256-GCM wrapping);
  - Add `webhook_deliveries`: `id, trigger_id, delivery_id, status ('accepted' | 'ignored' | 'failed'), run_id?, received_at` (unique key on `(trigger_id, delivery_id)` for replay protection).
- **Inbound endpoint (`apps/api/src/channels/webhooks.ts`)**:
  - `POST /webhooks/:triggerId` (also add `/webhooks/*` to `@control` forwarding to `api` in both `infra/railway/Caddyfile` and `infra/selfhost/Caddyfile`):
    - `github`: verify `X-Hub-Signature-256`, supporting `@kipivo` mentions in Issue/PR comments;
    - `sentry`: verify `Sentry-Hook-Signature`, extracting error stack traces and issue URL into an investigation prompt;
    - `generic`: verify `X-Kipivo-Signature-256` (HMAC-SHA256 over `deliveryId + "." + raw request body`) + `X-Kipivo-Delivery`;
    - After verification, trigger a background Bot/Run (`dispatch_source: 'webhook'`) using `prompt_template`, reusing the existing 30-minute unattended approval timeout; if the preferred isolation-capable Runner is offline, the Run enters `queued` and re-verifies capabilities on reconnect. Only the isolation-probe-verified `codex-isolated` executor is permitted; reject dispatch if preconditions are not met.
- **Management UI**: add a Webhooks tab in Web / Desktop Bot Settings (one-click copy URL, rotate signing secret, inspect last 20 delivery records).

### 2.2 Reverse MCP Server & OAuth 2.1 Provider (`apps/api` + `apps/web` + `infra/`)

- **Better Auth OAuth 2.1 tables & plugin (`apps/api/src/db/schema/auth.ts` + `db:generate`)**:
  - Use the official Better Auth OAuth 2.1 Provider plugin compatible with the repository version, enforcing Authorization Code + S256 PKCE. Follow the exact official schema required by the enabled configuration and generate migrations with `db:generate`.
  - Expose discovery endpoints in `apps/api`:
    - `GET /.well-known/oauth-authorization-server`
    - `GET /.well-known/oauth-protected-resource`
    - Also add `/.well-known/*` and `/mcp` to `@control` in both `Caddyfile`s.
- **Consent page (`apps/web/src/routes/(auth)/oauth-consent.tsx`)**:
  - Protected by authentication; clearly displays the third-party client name, authorized Workspace, and requested scopes (`read:runs`, `write:dispatch`), submitting allow/deny via a CSRF-protected POST form.
- **Streamable HTTP MCP endpoint (`apps/api/src/mcp-server/`)**:
  - `POST /mcp` (verifying OAuth Bearer token, scope, and Workspace ownership), exposing 4 controlled tools:
    1. `list_projects` (requires `read:runs`)
    2. `list_runs` (requires `read:runs`)
    3. `get_run_diff` (requires `read:runs`, returning truncation-guarded summary, check results, and Diff)
    4. `dispatch_task` (requires `write:dispatch`, creating only a `queued` Run; **strictly never expose `approve` / `merge` / `delete` tools**).

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - GitHub / Sentry / Generic signature verification passing and returning `401` on tampering, idempotent ignoring of duplicate `delivery_id`, and 30-minute unattended approval timeout to `expired`;
   - OAuth 2.1 authorization code token exchange, `/mcp` tool calls, `403` on missing scope, and cross-workspace authorization rejection.
2. Both `infra/railway/Caddyfile` and `infra/selfhost/Caddyfile` forward `/webhooks/*`, `/mcp`, and `/.well-known/*` and pass `caddy validate` (or config verification tests).
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are completely green.
