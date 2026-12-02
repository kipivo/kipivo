# M13: BYOK Model Key Management, Settings Center, and Spend/Loop Circuit Breakers

> Prerequisites: M12 merged into `main` with `bun run check` all green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
> **Security boundaries**:
>
> - User-submitted API keys must be symmetrically encrypted server-side (e.g., AES-256-GCM with a master key from environment variables) before persistence; **the API must never return plaintext keys** (return only a masked prefix/last-4 hint).
> - **Hard circuit breakers override every approval mode**: spending budget caps and anti-infinite-loop step limits are strictly enforced across all three modes (`ask` / `auto` / `never`) and cannot be bypassed.
> - Regular user accounts and the first registered user must never automatically receive server deployment admin privileges.

## 1. Objective

Deliver a complete user and Workspace Settings Center supporting BYOK (Bring Your Own Key) multi-model access, account-level defaults with Workspace overrides, and hard usage accounting plus circuit breakers to prevent runaway Agent spend.

## 2. Deliverables

### 2.1 Data Model and Control Plane Logic (`packages/protocol` + `apps/api`)

- Add business tables (application-layer UUIDv7, migrations generated via Drizzle `db:generate`):
  - `provider_credentials`: `id, owner_id, provider, label, base_url?, encrypted_api_key, key_hint, created_at`
  - `user_preferences`: `user_id, default_model, default_thinking_level, default_approval_mode, daily_spend_limit_cents?, monthly_spend_limit_cents?, updated_at`
  - `workspace_overrides`: `workspace_id, default_model?, default_approval_mode?, daily_spend_limit_cents?` (explicit exceptions overriding account defaults only)
  - `usage_ledger`: `id, workspace_id, user_id, bot_id?, run_id?, provider, model, input_tokens, output_tokens, estimated_cost_cents, created_at`
- Circuit breaker (`apps/api/src/agent/limits.ts`):
  - Before each `BotRuntime` inference turn, check whether daily/monthly cumulative spend exceeds budget; terminate immediately with an explicit error code (`spending_limit_reached`) when exceeded;
  - Enforce a maximum consecutive tool-call step count per conversation/Routine and detect repeated identical tool calls to prevent infinite loops (`loop_limit_reached`), adding matching error copy in `@kipivo/i18n/errors`.

### 2.2 Settings Center UI (`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`)

- Web / Desktop Settings Center:
  - Models & Keys (BYOK): add, test, and delete model Provider credentials; configure default model and thinking level;
  - Approvals & Safety: configure default approval mode, inspect/edit `allow / block` lists, and set daily/monthly spend caps;
  - Usage Overview: display recent token counts and estimated spend by Bot / model.
- Mobile: read-only view of current usage/budget status, quick toggle for default approval mode, and push alerts for budget warnings.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover: encrypted key persistence with no plaintext in RPC responses, account default -> Workspace override precedence, mandatory budget circuit breaking (including under `never` mode), infinite-loop step circuit breaking, and cross-user key isolation.
2. `packages/i18n` unit tests cover the newly added error code messages.
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
