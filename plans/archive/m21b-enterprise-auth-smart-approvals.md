# M21B: Enterprise Authentication, Sensitive-Path Tiered Approvals, Smart `auto` Evaluator & Prometheus Metrics

> **Execution Order**: Wave 4 · #2 (immediately after M21A).
> **Prerequisites**: M21A is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), `apps/api/src/db/schema/approvals.ts`, and `packages/protocol/src/bot.ts` before starting.
>
> **Security & Code Alignment Guardrails**:
>
> - **Do not duplicate existing primitives**: `packages/protocol/src/bot.ts` already defines `approvalMode: 'ask' | 'auto' | 'never'` (not `never_ask`), and `apps/api/src/db/schema/approvals.ts` already includes `approval_rules` (exact `allow` / `block`) and `approvals.expiresAt` (30-minute unattended timeout). This milestone only adds the **`auto`-mode review evaluator** and **sensitive-path glob tiered approvals**.
> - **`block` rules, budget circuit breakers, and loop breakers cannot be bypassed in any approval mode**; external web text, webhooks, and third-party inputs must be explicitly delimited as untrusted data and never treated as user instructions.
> - `/metrics` must only be reachable internally or with a dedicated `KIPIVO_METRICS_TOKEN` Bearer token; both `Caddyfile`s (`infra/railway/Caddyfile` and `infra/selfhost/Caddyfile`) explicitly return `404` to block public access.
> - Credentials continue using the existing local AES-256-GCM encryption and master-key rotation mechanism.

## 1. Goals

Complete enterprise authentication (Passkey / 2FA / optional Turnstile), fine-grained sensitive-path tiered approvals with the smart `auto` evaluator, and standard Prometheus `/metrics` operational observability.

## 2. Deliverables (Implementation Details)

### 2.1 Enterprise Security Auth & Bot Protection (`apps/api` + `apps/web` + `packages/blocks`)

- **Better Auth plugins & schema alignment (`apps/api/src/db/schema/auth.ts` + `db:generate`)**:
  - Enable the `passkey` plugin → add `passkeys` table;
  - Enable the `twoFactor` plugin → add `two_factor_enabled` column to `user` + `two_factors` table (including encrypted recovery codes);
  - Optional **Cloudflare Turnstile** (validates `cf-turnstile-response` on sign-up/sign-in when `TURNSTILE_SECRET_KEY` + `VITE_TURNSTILE_SITE_KEY` are configured; disabled automatically when unconfigured).
- **Explicit multi-client auth & sensitive-action boundaries**:
  - Accounts with 2FA enabled signing in via email/password or GitHub OAuth must complete Kipivo TOTP verification or atomically consume a recovery code before a full session is issued;
  - Passkey sign-in enforces `userVerification: "required"`, with the server verifying the WebAuthn signature and UV flag; a full session is issued directly after biometric or device PIN verification;
  - Web PKCE grants for Desktop / Mobile and Device Flow confirmations for CLI `kipivo login` all require a full session;
  - Accounts with 2FA enabled executing `account.delete` or disabling 2FA must verify their current password plus a valid TOTP or single-use recovery code, or complete fresh Passkey UV re-authentication. Passkey re-auth tokens bind to the current account, session, and specific action, expire quickly, and are single-use.
- **Frontend**: Web / Desktop Settings security page supports registering/removing Passkeys and enabling/disabling 2FA (QR code + one-time recovery code display); Web sign-in page supports one-click Passkey sign-in and a 2FA code verification step.

### 2.2 Sensitive-Path Tiered Approvals & Smart `auto` Evaluator (`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks`)

- **Sensitive-path tiered approvals (CODEOWNERS-style)**:
  - Add table `project_path_rules` (`id, project_id, glob_pattern, min_approver_role ('maintainer' | 'owner'), require_manual_ask: boolean, created_at`);
  - Runner reports the list of modified file paths `changed_files?: string[]` in `run.finished(ok)` (sync `packages/protocol/src/ws.ts` and `fixtures/ws-messages.json`, advertised via `hello.capabilities.changed_files`; when omitted by older Runners, the server parses the full Diff artifact; if path rules exist and the changed file set cannot be determined, force manual owner approval—**never trust frontend client claims**);
  - The control plane evaluates `project_path_rules` when a Run enters `awaiting_review` and on `runs.approve`: matching sensitive paths (e.g., `migrations/**`, `apps/api/src/auth/**`, `infra/**`) enforces `ask` and verifies the approver holds `min_approver_role` (integrated with M21A RBAC).
- **Complete the evaluator for existing `approvalMode = 'auto'` (`apps/api/src/bots/auto-approver.ts`)**:
  - When existing `approval_rules` (`block` first, then `allow`) do not match and `approvalMode === 'auto'`, invoke a lightweight evaluator to judge whether the tool call / external fetch aligns with the user's intent (strictly wrapping external responses/webhooks inside untrusted-data delimiters);
  - Auto-allow with an audit reason when the evaluator returns `allow`; safely fall back to a normal pending approval card on `ask`, budget exhaustion, or evaluator error;
  - Enhance approval cards with "Approve & Always Allow" / "Deny & Always Block" shortcuts that persist directly into existing `approval_rules`.

### 2.3 Prometheus `/metrics` Observability (`apps/api` + `infra/`)

- Expose `GET /metrics` in `apps/api/src/control-plane/metrics.ts` (`Content-Type: text/plain; version=0.0.4`, checking `Authorization: Bearer ${KIPIVO_METRICS_TOKEN}`; return `404` when the token is unconfigured):
  - `kipivo_http_requests_total{route,status}`, `kipivo_http_request_duration_seconds`
  - `kipivo_runners_online{kind}`, `kipivo_runs_by_status{status}`, `kipivo_sse_connections_active`
  - `kipivo_push_failures_total`, `kipivo_webhook_deliveries_total{provider,status}`
- Add `@metrics path /metrics /metrics/*` → `respond 404` to both `infra/railway/Caddyfile` and `infra/selfhost/Caddyfile`.

## 3. Acceptance Criteria

1. `packages/protocol/fixtures/ws-messages.json` covers `run.finished(ok).changed_files`, with bidirectional TS (Zod) + Rust (serde) tests green.
2. `apps/api` unit tests cover:
   - Passkey registration/verification, 2FA setup/verification and recovery-code consumption, and mock Turnstile verification;
   - Sensitive-path glob match forcing `ask` and rejecting insufficient-role approvals, `auto` evaluator (mock model) allowing and falling back, and unbypassable hard `block` rules;
   - `/metrics` returning `404/401` when unconfigured or unauthorized, and standard Prometheus text output with a valid token.
3. Both `Caddyfile`s pass verification blocking `/metrics`.
4. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are completely green.
