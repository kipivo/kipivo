# M22: Elastic Cloud Sandbox, Subscription Plans & Fine-Grained Token / Resource Billing Engine

> **Execution Order**: Wave 4 · #3 (immediately after M21B; required only when operating hosted SaaS).
> **Prerequisites**: M21B is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), `apps/api/src/sandbox/provider.ts`, and `apps/api/src/db/schema/settings.ts` before starting.
>
> **Core Principle (Zero Lock-In for Open-Source Self-Hosting)**:
>
> - Billing, plan quotas, and hosted cloud Sandbox adapters are all enabled on demand via environment variables; pure self-hosted deployments (without Stripe or cloud Sandbox credentials) remain 100% functional with zero implicit external dependencies.
> - Strictly separate **BYOK traffic (usage tracked only; never deducts platform Credits)** from **hosted model / cloud Sandbox traffic (real-time atomic Credit reservation and settlement)**.
> - Automated tests must never call real cloud Sandbox APIs or real Stripe APIs—always use mock HTTP endpoints.

## 1. Goals

Build on the existing `SandboxProvider` and M13 `usage_ledger` foundation to integrate a production-grade elastic cloud Sandbox and establish the subscription plans, itemized token/resource pricing, and Stripe billing loop required for hosted SaaS operations.

## 2. Deliverables (Implementation Details)

### 2.1 Elastic Cloud Sandbox Adapter (`apps/api/src/sandbox/`)

- Under the existing `SandboxProvider` interface (`apps/api/src/sandbox/provider.ts`), add a production cloud adapter alongside the local `docker` adapter (such as **Fly Machines** or **E2B**):
  - Support on-demand cold start, persistent volume mounts, idle auto-suspend, and crash recovery/rebuild;
  - Continue running the standard `kipivo daemon` inside the container, connecting back to the control plane over `/ws/runner` and reusing all existing security boundaries, approval flows, and human browser handoff mechanisms.

### 2.2 Subscription Plans & Hard Quotas (`apps/api` + `packages/protocol`)

- Add billing and quota tables (application-generated UUIDv7, Drizzle migration via `db:generate`):
  - `billing_plans` (`free` / `pro` / `team`): defines max Bots, max concurrent Runs, monthly included Credits, per-file size cap, cloud Sandbox minute quota, and file retention days;
  - `subscriptions`: `id, workspace_id, plan_code, stripe_customer_id, stripe_subscription_id, status ('active' | 'past_due' | 'canceled' | 'trialing'), current_period_end`;
  - `credit_ledger`: immutable append-only ledger (top-ups, monthly grants, usage deductions, refunds, ops grants; balances protected against concurrent over-deduction via transactional row locks);
  - `billing_events`: idempotent Stripe webhook deduplication table (unique on `stripe_event_id`).
- Monthly grants bind to their subscription billing period and expire at period end. Successful Stripe renewal payments idempotently issue the new period's monthly grant. Permanent top-up balances carry across periods and remain usable even after plan downgrades.
- Reservations and settlements consume valid buckets in FEFO order: current monthly grant first, then time-limited grants (ordered by earliest expiry), and finally permanent top-up balance. Failed or released reservations refund back proportionally to the originating buckets, while already-expired buckets remain unusable. Stripe refunds deduct only from the associated top-up bucket.
- Enforce unified `checkEntitlement()` checks at Bot creation, Run dispatch, cloud Sandbox launch, and file upload entry points (100% pass-through when billing env vars are disabled).

### 2.3 Fine-Grained Token & Multi-Resource Pricing Engine (`apps/api/src/agent/` + `apps/api/src/billing/` + `packages/blocks`)

- **Versioned price table (`model_pricing`)**: records itemized unit prices keyed by `(provider, model, effective_from)` so price updates never retroactively alter settled bills.
- **Extend `usage_ledger` & reservation/settlement logic**:
  - Extend `usage_ledger` in `apps/api/src/db/schema/settings.ts` with `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, and `billing_source ('byok' | 'hosted')`;
  - Add resource metering items: cloud Sandbox runtime seconds (`sandbox_seconds`) and object storage footprint (`storage_bytes`);
  - Atomically reserve Credits prior to hosted calls, immediately release on failed calls with zero billable usage, and rely on existing maintenance sweeps to reclaim orphan reservations older than 15 minutes.
- **Stripe subscription & top-up loop**:
  - Support Stripe Checkout (plan upgrades/downgrades, pay-as-you-go Credit top-up packs), Customer Portal (billing & invoice management), webhook signature verification and idempotent ledger posting, plus payment-failure grace periods and automatic downgrade protection;
  - When billing is enabled, Web / Desktop Settings display current plan, quota utilization, remaining Credits, top-up entry, and Customer Portal link (automatically hidden when disabled).

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - Cloud `SandboxProvider` lifecycle (start / suspend / resume / destroy via mock HTTP);
   - Exact micro-cent pricing for itemized tokens (including cache read/write and reasoning) and Sandbox seconds;
   - Zero Credit deduction in BYOK mode, insufficient-balance circuit breaking in hosted mode, no negative balance under concurrency, and reservation release on failure;
   - Stripe webhook signature verification, duplicate delivery idempotency, and plan quota enforcement;
   - 100% unblocked self-hosted bypass when billing environment variables are unset.
2. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are completely green.
