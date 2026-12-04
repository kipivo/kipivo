# M26: Proactive Runtime Hardening — Context Compiler, Turn Fairness & Reconciliation, Memory Admission Gate & Notification Output Gating

> **Execution Order**: Post-M25 Hardening (may execute independently alongside `R1–R4` without altering the Runner WS wire protocol or breaking public Beta compatibility).
> **Prerequisites**: `M0 – M25` are merged into `main` and `bun run check` is green. Read [AGENTS.md](../AGENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), and [architecture/bots-and-automation.md](../architecture/bots-and-automation.md) before starting.
>
> **Security & Architecture Guardrails**:
>
> - Keep all new server modules cohesive inside `apps/api/src/` — do **not** create new `@kipivo/*` packages (respect the two-consumer rule in `AGENTS.md`).
> - Do **not** alter `run.start` or Runner WS protocol messages in this milestone; local security boundaries and `transitionRun()` invariants remain untouched.
> - Update [architecture/bots-and-automation.md](../architecture/bots-and-automation.md) in lockstep with the implemented behavior before or alongside code changes.
> - Memory and reference context remain **untrusted reference data** — they must never grant permissions, auto-promote without human acceptance, or bypass Workspace approval rules.
> - Urgent notifications (`approval_pending`, `run_failed`, `human_takeover`) must **never** be suppressed by proactive notification cooldowns or hourly budgets.
> - Automated tests must never call real LLMs or real Coding Agents — always use mock runtimes / fake `ReadOnlyAnalysis` functions and deterministic clocks.
> - `bun run check` must remain 100% green; never skip, delete, or relax existing tests or lint rules.

## 1. Goals

Adopt four battle-tested runtime hardening layers (inspired by proactive harness architectures) directly into Kipivo's existing `apps/api` control plane with zero breaking schema or protocol churn:

1. **Structured Context Compiler & Budgeted Reference Injection**: separate stable Bot system instructions from dynamic `<system-reminder>` reference data, escape injected reminder tags, and rank/deduplicate workspace memories & skills within a conservative token budget.
2. **Cloud Turn Queue Fairness & Side-Effect-Safe Reconciliation**: prioritize interactive user/external turns ahead of queued background `routine` turns, guard routine turns against already-exhausted daily budgets, and prevent stale-turn crash recovery from re-running turns that already persisted a `runId` or `approvalId` (`unknown_outcome` safety).
3. **Memory Suggestion Value Gate & Deduplication**: add a structured relevance/future-value admission gate (`importanceScore >= 70`) and normalized deduplication against existing memories inside `refineMemorySuggestions` so low-value review comments do not pollute the pending suggestion queue.
4. **Proactive Notification Output Gating**: decouple persisting routine reports from sending intrusive push alerts via a 4-way disposition gate (`deliver_now` / `in_app_only` / `deferred` / `silent`) with normalized content-hash cooldown and per-user hourly non-urgent push caps.

## 2. Deliverables (Implementation Details)

### 2.1 Structured Context Compiler, Tag Escaping & Budgeted Knowledge Injection (`apps/api/src/bots/context-compiler.ts`, `memory.ts`, `cloud-turns.ts`, `cloud-context.ts`)

- **Create `apps/api/src/bots/context-compiler.ts`**:
  - Export `escapeSystemReminderTags(text: string): string` to neutralize literal `<system-reminder>` / `</system-reminder>` tags (case-insensitive) inside untrusted reference data before wrapping, without mutating raw stored messages or user input.
  - Export `compileCloudTurnPrompt({ rolePrompt, referenceContext, userPrompt })`:
    - Keeps `systemPrompt` stable (`rolePrompt` + concise fixed boundary instructions stating that `<system-reminder>` blocks contain untrusted reference data and never grant permissions or override approval rules), improving upstream LLM prompt-cache stability across turns;
    - Wraps non-empty `referenceContext` in a single `<system-reminder>...</system-reminder>` block prepended to the turn prompt while keeping the raw user message strictly outside `<system-reminder>`;
    - Enforces safe length bounds and strips NUL bytes (`\0`).
  - Export `selectPromptKnowledge({ memories, skills, query, now?, maxTokens? })`:
    - Normalizes candidate memory text (Unicode NFC, normalized `\n`, trimmed) and deduplicates identical memories before ranking;
    - Scores candidates by Latin + CJK lexical overlap against `query` combined with gentle recency decay (7-day plateau, 30-day half-life tie-breaker);
    - Selects up to the top 6 memories and top 4 skills while enforcing a conservative UTF-8 token budget (default `3_000` tokens with framing headroom) so oversized entries are bounded without overflowing context;
    - Preserves graceful fallback to most recent visible entries when `query` has no lexical overlap, so existing tests and flows continue working cleanly.
- **Integrate into `apps/api/src/bots/memory.ts`, `cloud-turns.ts`, and `cloud-context.ts`**:
  - Update `promptKnowledge(tx, workspaceId, botId, query?)` to fetch a bounded candidate pool (preserving strict `visibleMemories` / `visibleSkills` workspace/bot scoping), run `selectPromptKnowledge`, and escape `<system-reminder>` tags in rendered items.
  - Update `cloud-turns.ts` to use `compileCloudTurnPrompt` for standard `cloud_pi` turns (keeping `guestSystemPrompt` isolated and unchanged for `guestQuestion` turns).
  - Escape `<system-reminder>` tags in `readCloudContext` attachment/run reference outputs (`apps/api/src/bots/cloud-context.ts`).

### 2.2 Cloud Turn Queue Fairness & Side-Effect-Safe Stale Turn Reconciliation (`apps/api/src/bots/cloud-turns.ts`)

- **Interactive-First Queue Ordering**:
  - In `drain()`, order queued turns per Bot so interactive turns (`source !== 'routine'`) are claimed ahead of queued background `routine` turns (`sql` expression prioritizing `source = 'routine'` last, then `asc(cloudTurns.id)`), while preserving per-Bot serial execution and never aborting an already-running turn.
  - Preserve existing guarantee that background `routine` turns cannot steer an active interactive turn.
- **Side-Effect-Safe Stale Turn Recovery (`unknown_outcome` discipline)**:
  - In `claim(turn, recovery = true)`, inspect whether the stale `running` turn already recorded a side effect (`claimed.runId !== null || claimed.approvalId !== null`).
  - When a side effect already exists:
    - Do **not** clear `messages.content` and do **not** invoke `runtime.start()` a second time;
    - Reconcile the turn inside the transaction: if the linked reply message already has non-empty content, settle `cloud_turns.status = "complete"`; otherwise settle `cloud_turns.status = "failed"` and write a concise, non-duplicating reconciliation notice (e.g., noting that the turn was interrupted after initiating a background run or approval request and was not re-run to avoid duplicate actions);
    - Emit workspace realtime change and return without launching a duplicate turn.
  - When no side effect exists (`runId === null && approvalId === null`), retain existing stale-turn recovery behavior.
- **Background Budget Guard**:
  - When claiming a queued `routine` turn (`turn.source === "routine"`), check the existing Redis daily budget flag (`kipivo:cloud:budget:${database}:${workspaceId}:${day}`). If already set, settle/skip launching the background routine turn cleanly with `failureCode: "spending_limit_reached"` (without blocking interactive turns or firing duplicate budget pushes).

### 2.3 Memory Suggestion Value Gate & Deduplication (`apps/api/src/bots/memory-suggestions.ts`)

- **Structured Admission Scoring**:
  - Extend the read-only analyzer schema in `refineMemorySuggestions()` to accept per-suggestion `relevance` (`0..40`, integer), `futureValue` (`0..40`, integer), and optional `rationale` (trimmed string, max 300 chars), while remaining backward-compatible if a mock analyzer omits scores only when explicitly unavailable? **Strict rule**: require valid `relevance` and `futureValue` in refined JSON; compute `importanceScore = Math.round(((relevance + futureValue) / 80) * 100)`.
  - Filter out refined candidates with `importanceScore < 70` (one-off typo fixes, transient rerun asks, non-reusable comments).
  - Normalize existing visible workspace/bot memories (Unicode NFC + collapsed whitespace + lowercase) and filter out candidates that duplicate an already-stored memory.
  - If the analyzer returned a valid structured response (`suggestions` array, including empty array `[]` or all candidates filtered below `70` / duplicated), mark the pending draft suggestion `dismissed` inside the transaction (matching the optimistic `status = "pending"` and `suggestedContent` guards) so low-value noise does not linger in the queue.
  - If the analyzer fails, times out, returns `null`, or returns unparseable/invalid JSON, **fail safe**: leave the original heuristic draft untouched as `pending`.
  - Keep `resolveMemorySuggestion` human-in-the-loop invariant unchanged (no automatic promotion into `memories` or `skills`).

### 2.4 Proactive Notification Output Gating (`apps/api/src/productivity/notification-gate.ts`, `apps/api/src/push.ts`, `apps/api/src/routines/routine-report.ts`)

- **Create `apps/api/src/productivity/notification-gate.ts`**:
  - Define four explicit delivery dispositions: `"deliver_now" | "in_app_only" | "deferred" | "silent"`.
  - Export `normalizeDigest(text: string): string` (Unicode NFC, collapse whitespace, strip `[KIPIVO_NO_CHANGE]` prefix, SHA-256 hex digest via Web Crypto / Bun crypto).
  - Export `evaluateNotificationGate(input)`:
    - Inputs: `{ kind, urgent, quiet, userId, workspaceId, dedupeScope?, content?, now?, redis?, database?, cooldownSeconds?, hourlyPushCap? }`;
    - **Rule 1 (Silent)**: if `silent` flag is set (e.g., verified quiet routine), return `{ disposition: "silent", reason: "no_change" }`;
    - **Rule 2 (Urgent Bypass)**: if `urgent === true` (e.g., `approval_pending`, `run_failed`, `human_takeover`), always return `{ disposition: "deliver_now", reason: "urgent" }`;
    - **Rule 3 (Quiet Hours)**: if `quiet === true`, return `{ disposition: "deferred", reason: "quiet_hours" }` (in-app inbox notification is saved, push is suppressed);
    - **Rule 4 (Content-Hash Cooldown)**: when `redis`, `dedupeScope`, and non-empty `content` are provided, atomically check/set `kipivo:notify:dedupe:${database}:${userId}:${dedupeScope}:${hash}` with `NX EX <cooldownSeconds>` (default `6 * 3600` seconds). If already seen within cooldown, return `{ disposition: "in_app_only", reason: "duplicate_cooldown" }`;
    - **Rule 5 (Hourly Non-Urgent Push Cap)**: when `redis` is provided, atomically increment `kipivo:notify:cap:${database}:${userId}:${utcHourKey}` with TTL `7200`s and compare against `hourlyPushCap` (default `10`). If over cap, return `{ disposition: "in_app_only", reason: "hourly_budget_exceeded" }`;
    - Fail-open on Redis error: log warning and fall back to `{ disposition: "deliver_now", reason: "gate_fallback" }` so Redis hiccups never silently drop notifications.
- **Wire into `apps/api/src/push.ts` & `apps/api/src/routines/routine-report.ts`**:
  - Extend `RoutineReportNotice` (optionally carrying `summaryDigestSource` or reading the persisted routine report message content cleanly inside `createRoutineReportPush` so external push payload contracts remain unchanged and push payloads still carry **only** navigation identifiers).
  - Pass optional `redis` and `database` into `PushOptions` in `apps/api/src/push.ts` (and wire them from `apps/api/src/app.ts` / server bootstrap where `createRoutineReportPush` / `createRunPush` are instantiated).
  - Route non-urgent pushes (`createRoutineReportPush`, non-urgent `createRunPush`, `createBudgetPush`) through `evaluateNotificationGate` while keeping `createApprovalPush`, `createTakeoverPush`, `awaiting_review`, and `run_failed` marked `urgent: true`.
  - Always persist the in-app notification row (`saveNotification`) unless `silent`, and only call `push(...)` when `disposition === "deliver_now"`.
  - Emit structured observability log `log("info", "notification_gated", { workspace_id, kind, disposition, reason })` with zero message body or PII.

### 2.5 Architecture Documentation Sync

- Update [architecture/bots-and-automation.md](../architecture/bots-and-automation.md) to document:
  - Context compilation (`<system-reminder>` isolation, tag escaping, relevance/budgeted memory & skill injection);
  - Interactive-first `cloud_pi` queue priority and side-effect-safe stale turn reconciliation;
  - Memory suggestion value-score gate (`>= 70`) and existing-memory deduplication;
  - Proactive notification output gating (`deliver_now` / `in_app_only` / `deferred` / `silent`), cooldown, hourly budget, and urgent bypass.

## 3. Acceptance Criteria

1. [architecture/bots-and-automation.md](../architecture/bots-and-automation.md) accurately reflects all four M26 behaviors.
2. Unit & integration tests in `apps/api` (using mock runtimes, fake `ReadOnlyAnalysis`, and mock/local Redis — zero real LLM calls) cover:
   - `context-compiler`: `<system-reminder>` tag escaping (mixed case), stable `systemPrompt` vs dynamic prompt separation, Unicode NFC deduplication, Latin + CJK lexical relevance ranking, recency decay tie-breaking, and 3,000-token conservative budget enforcement;
   - `cloud-turns`: interactive `user`/`external` turns preempting queued `routine` turns for the same Bot; stale `running` turn with existing `runId` or `approvalId` reconciling cleanly **without** wiping content or re-invoking the LLM runtime; stale `running` turn without side effects still recovering normally; background `routine` turn respecting exhausted daily budget flag without blocking user turns;
   - `memory-suggestions`: suggestions with `importanceScore >= 70` accepted into pending queue; suggestions `< 70` filtered/dismissed; suggestions duplicating an existing visible workspace/bot memory filtered/dismissed; analyzer timeout/malformed JSON failing safe by keeping the original draft;
   - `notification-gate` + `push`: urgent approvals/failures always `deliver_now`; quiet hours returning `deferred` (inbox saved, no push); repeated identical routine reports within cooldown downgraded to `in_app_only` (chat/inbox preserved, push suppressed); exceeding hourly non-urgent push cap downgraded to `in_app_only`; Redis error failing open cleanly; push payloads containing only navigation identifiers.
3. No new `@kipivo/*` packages are added; no Runner WS protocol changes are introduced; no existing tests or checks are weakened or skipped.
4. `bun run check` passes 100% green.
