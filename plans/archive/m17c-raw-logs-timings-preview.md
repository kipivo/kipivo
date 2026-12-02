# M17C: Raw Terminal Output Viewer, Stage Timings Analysis, Visual Preview Comparison & Pre-Review Loop

> **Execution Order**: Wave 2 · #3 (immediately after M17B).
> **Prerequisites**: M17B is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security & Boundary Guardrails**:
>
> - The `[preview]` block in `.kipivo.toml` must strictly be read from **`base_sha`** (preventing the Executor from tampering with commands inside the worktree); command execution is guarded by timeouts, process-group termination, environment variable allowlists, and per-file size caps.
> - Visual previews and large raw logs continue using M11 control-plane file storage and authenticated streaming downloads (with `nosniff` / `CSP: sandbox`); never expose user code or images as public URLs.
> - Memory/Skill suggestions distilled from rejection feedback must require **explicit one-click user confirmation** before being written; never silently pollute Memory.
> - Pre-review Reviewer Bots are strictly restricted to read-only analysis (no write or merge tools), and automated tests must never invoke real models—always use mocks.

## 1. Goals

Complete the final four pieces of the Proof-of-Work review evidence chain: raw terminal output inspection with per-stage timing breakdown, before/after visual comparison for frontend UI changes, automated read-only risk pre-review by a Reviewer Bot, and one-click distillation of rejection feedback into team Memory/Skills.

## 2. Deliverables (Implementation Details)

### 2.1 Raw Terminal Output Viewer & Stage Timings Analysis (`crates/runner` + `packages/protocol` + `apps/api` + `packages/blocks`)

- **Stage timings persistence (`apps/api/src/db/schema/runs.ts` + `packages/protocol/src/run.ts`)**:
  - Add optional `timings: jsonb` to `runs` (`{ queuedMs?, worktreeMs?, executorMs?, checks?: Array<{ name, durationMs, ok }>, mergeMs? }`), with queue latency calculated by the control plane and stage durations attached by the Runner in `run.finished` / `merge.succeeded` (backward-compatible optional fields; sync `fixtures/ws-messages.json`).
- **Raw log view (`packages/blocks/src/timeline/`)**:
  - Add a "Structured Steps / Raw Terminal Output" toggle to `AgentTimeline`:
    - Strip unsafe control characters and safely render basic ANSI colors (never use `dangerouslySetInnerHTML`);
    - Support in-page keyword search/highlighting and one-click download of full raw log text (reusing M11 streaming file downloads for logs exceeding inline caps);
    - Render a stage timing breakdown bar at the top to quickly spot slow tests or commands.

### 2.2 Frontend Visual Preview & Before/After Comparison Artifact (`crates/runner` + `apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`)

- **Explicit design to avoid `artifacts` / `files` unique-constraint conflicts**:
  - Currently `artifacts` has primary key `(run_id, kind)` and `files` has `unique(run_id, artifact_kind)`. To support uploading multiple Before/After screenshots for a single Run without breaking existing constraints (migration via `db:generate`):
    1. Add `'preview_asset'` to `fileKind` in `packages/protocol/src/files.ts`; update the `files_artifact_scope` CHECK constraint in `apps/api/src/db/schema/files.ts` to allow `kind = 'preview_asset'` with `run_id` set and `artifact_kind IS NULL` (bypassing the `(run_id, artifact_kind)` unique constraint while preserving Run ownership checks and expiration cleanup);
    2. Add `'visual_preview'` and `'ai_review'` to `artifactKind` in `packages/protocol/src/run.ts`;
    3. After uploading preview images (PNG/WebP/JPEG, enforcing hard caps such as ≤5MB per image and ≤10 images per Run) to obtain `fileId`s, the Runner reports a single `artifact(kind = 'visual_preview')` whose `content` is a structured JSON manifest: `{ items: Array<{ label, beforeFileId?, afterFileId? }> }`.
- **Runner config loading (`crates/runner`)**:
  - Read the optional `[preview]` block from `.kipivo.toml` at `base_sha` (`before_cmd?`, `after_cmd?`, `glob` such as `.kipivo-preview/*.png`, `timeout_secs?`), execute safely inside the isolated worktree, and upload allowlisted MIME types.
- **Frontend comparison UI**:
  - When a `visual_preview` artifact exists, Web/Desktop `DiffReviewPane` and Mobile Run details render a "Before / After" side-by-side or slider comparison view so users can verify UI changes directly from mobile before approving.

### 2.3 One-Click Distillation of Rejection Feedback into Memory / Skill (`apps/api` + `packages/protocol` + `packages/blocks`)

- **Schema (`apps/api/src/db/schema/memory.ts` + `db:generate`)**:
  - Add table `memory_suggestions`: `id, workspace_id, project_id?, bot_id?, source_run_id, suggested_content, target_kind ('memory' | 'skill'), status ('pending' | 'accepted' | 'dismissed'), created_at`.
- **Distillation & confirmation flow**:
  - When a user submits `runs.reject` (with overall feedback or inline comments), generate 1–2 reusable guideline suggestions (distilled via a lightweight model if available, or deterministically drafted from non-empty feedback when no model is configured) saved as `pending`;
  - Add oRPC endpoints: `memories.listSuggestions({ workspaceId })` and `memories.resolveSuggestion({ suggestionId, decision: 'accept' | 'dismiss', editedContent? })`;
  - Write to `memories` (`scope: 'workspace'`) or `skills` only after the user explicitly confirms.

### 2.4 Read-Only Reviewer Bot Pre-Review Summary (`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`)

- **Schema**: add optional `reviewer_bot_id` to `projects` (foreign key to `bots.id`, validated to belong to the same Workspace).
- **Execution mechanism**:
  - When an execution Run transitions to `awaiting_review`, if the Project has a `reviewer_bot_id` configured and a model is available, the control plane asynchronously triggers a **strictly read-only pre-review** (no tools granted; fed only the truncation-guarded Diff and `.kipivo.toml` check results), producing a structured risk summary (security boundaries, missing tests, breaking changes, risk level) saved as `artifacts(run_id, kind = 'ai_review')` and broadcast via SSE invalidation;
  - Pre-review failure or timeout must degrade gracefully and never block human review of the main Run; Web/Desktop/Mobile surface the risk summary prominently at the top of approval cards and diffs.

## 3. Acceptance Criteria

1. `packages/protocol/fixtures/ws-messages.json` covers the new `timings` and `artifactKind` entries, with bidirectional TS (Zod) + Rust (serde) tests green.
2. `crates/runner` integration tests cover reading `[preview]` from `base_sha` (tampering with `.kipivo.toml` in the worktree has no effect), timeout process-group kill, and multi-image `visual_preview` manifest reporting.
3. `apps/api` unit tests cover:
   - Binding multiple `preview_asset` files to one Run without hitting unique constraints, cross-workspace download blocking, and expiration cleanup;
   - Generating `memory_suggestions` and persisting to Memory/Skill only upon explicit `accept`;
   - Reviewer Bot pre-review writing `ai_review` artifact (using a mock model), and failure not blocking main Run approval.
4. `packages/blocks` unit tests cover ANSI sanitization (zero HTML injection) and stage timing display.
5. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
