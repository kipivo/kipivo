# M17D: Three-Tier Dispatch Flows, Three In-Flight Interactive Cards (With Deny Notes) & Real-Time `Steer / Queue`

> **Execution Order**: Wave 2 · #4 (immediately after M17C).
> **Prerequisites**: M17C is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), `packages/protocol/src/ws.ts`, and `apps/api/src/db/schema/approvals.ts` before starting.
>
> **Security & Protocol Guardrails**:
>
> - This milestone extends the Runner WS protocol (structured interactive prompts, deny notes, in-flight `Steer` / `Queue`) and dispatch flow enums. **Before modifying code, update [ARCHITECTURE.md](../../ARCHITECTURE.md)** protocol tables and approval documentation first.
> - Any change to Runner WS messages must be synced to `packages/protocol/fixtures/ws-messages.json` and pass bidirectional TS (Zod) and Rust (serde) contract tests; declare new capabilities via `hello.capabilities` (`interactive_prompts?: true`, `run_steer?: true`) to stay backward-compatible with older Runners.
> - **`S → R` commands must never add executable commands, environment variables, local paths, or credential fields**: `run.steer` / `run.queue` / `run.approval_decision` carry only length-bounded plaintext user messages, structured option answers, or enum decisions.
> - `packages/blocks` must never import Tauri / Expo / React Native APIs (Desktop "Open Worktree in local editor/terminal" must be injected via optional `HostProvider` callbacks with zero `if (isDesktop)` branches); `apps/mobile` must never import `@kipivo/ui` / `@kipivo/blocks`.
> - Drizzle schema changes must generate migrations with `bun --filter @kipivo/api db:generate`; automated tests must never call real models or real Coding Agents.

## 1. Goals

Close the in-flight human-in-the-loop gap for Kipivo-managed Runs: allow choosing among three dispatch flows (`Run` / `Analyze, then do` / `Wait for Go`), push three rich interactive card types during execution (permission requests with diff preview and context, multi-choice questions, and Markdown plan reviews—each supporting corrective notes on denial), enable live `Steer` mid-turn interjections, `Queue` follow-ups, and automatic resume after hitting usage-limit reset windows, plus quality-of-life polish for Desktop one-click Worktree opening and common BYOK provider presets.

### Finalized Implementation Decisions

- Default to `Run`. Gate features per executor using `flow_modes`, `questions`, `steer`, and `queue` advertised in `hello.capabilities.executor_features`. `Wait for Go` requires the executor to enforce read-only mode prior to Go and switch to writable execution only after Go; `MockExecutor` must cover the full flow. Unknown, older, or less-capable executors keep only the flow modes they support. Real-time `Steer` requires mid-turn injection capability; executors supporting only sequential input expose `Queue`. Receipt acknowledgements are persisted via `run.input_received`, with reconnect redelivery deduplicated by input ID.
- ACP v1 permission responses follow the standard format. The control plane persists deny notes, and after denying the active request, the Runner feeds the note as corrective feedback into the next turn of the same session. Questions and plan reviews are offered according to executor-confirmed capabilities.
- BYOK presets cover OpenAI, OpenRouter, Anthropic native and compatible endpoints, DeepSeek, and self-hosted OpenAI-compatible / Ollama gateways. The UI prompts for HTTPS endpoints and valid credentials. The control plane continues rejecting private-network and loopback addresses, and no Runner inference proxy is added in this phase.

## 2. Deliverables (Implementation Details)

### 2.1 Three In-Flight Interactive Cards & "Deny with a Note" (`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks` + `apps/mobile`)

- **Protocol & approval model extensions (`packages/protocol/src/bot.ts` + `ws.ts` + `apps/api/src/db/schema/approvals.ts` + `db:generate`)**:
  - Add `'agent_question'` (structured multi-choice question) and `'plan_review'` (pre-execution plan approval) to `approvalKind`;
  - Extend `approvalPayload` with optional structured context fields:
    - `context?: { lastUserPrompt?: string; agentExcerpt?: string }` (shows the user's previous prompt and what the Agent just said so mobile users understand the request in one second);
    - `patchPreview?: string` (for file-edit / `apply_patch` permission requests, showing a compact Unified Diff preview with a hard truncation cap);
    - `questions?: Array<{ id: string; prompt: string; options: Array<{ id: string; label: string; description?: string; preview?: string }>; multiSelect?: boolean }>`;
    - `planMarkdown?: string` (body of a `plan_review` card, rendered with safe Markdown).
  - Extend `approvals.decide` and WS `run.approval_decision` with optional:
    - `note?: string` (**Deny with a note / plan rejection feedback / Go instructions**, letting the user steer the Agent instead of failing outright);
    - `answers?: Record<string, string[] | string>` (selected options or custom text answering `agent_question`).
- **Runner interactive bridge (`crates/runner/src/approvals.rs` + `executor/acp.rs`)**:
  - For ACP permission, question, and plan requests, extract compact edit diff previews (e.g., `apply_patch` / edit tools) and recent context excerpts to report upward;
  - Safely forward user `note` / `answers` back into the corresponding ACP session. For native responses that do not accept a permission note, initiate the next turn in the same session per the finalized decision above.
- **Cross-platform interactive UI (`packages/blocks/src/bots/bot-approval-card.tsx` + `apps/mobile/src/bots/approval-card.tsx`)**:
  - **Permission card**: shows project/device, trigger context, edit diff preview, and "Allow / Always Allow / Deny (expandable note input)";
  - **Question card**: single/multi-select option buttons + aligned option preview blocks (code/diagrams) + custom text input;
  - **Plan card**: renders the plan via safe Markdown with "Approve & Start (Go)" and "Send Back with Note".

### 2.2 Three-Tier Dispatch Flows: `Run` / `Analyze, then do` / `Wait for Go` (`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`)

- **Schema & contracts (`runs.ts` + `rpc.ts` + `db:generate`)**:
  - Add `runFlowMode` enum: `'run' | 'analyze_then_do' | 'wait_for_go'` (default `'run'`);
  - Add `flowMode` column to `runs`, and add optional `flow_mode` to `runs.create`, `messages.send`, and WS `run.start` (strict enum validation; no executable instructions passed).
- **Execution behavior (`crates/runner` + `apps/api`)**:
  - `run`: preserves existing direct execution behavior;
  - `analyze_then_do`: instructs the executor to analyze the repo first, ask clarifying `agent_question`s on ambiguity, then edit code in the Worktree and run `.kipivo.toml` checks;
  - `wait_for_go`: produces an analysis and Markdown plan first, pauses via a `plan_review` approval card waiting for the user to click **Go (with optional note)** before modifying code, and revises the plan if sent back with a note.
- **Frontend selector**: add a lightweight 3-mode flow switcher to Web / Desktop / Mobile dispatch and chat composers (remembering last preference, defaulting to `Run`).

### 2.3 In-Flight `Steer`, `Queue` & Auto-Resume on Usage-Limit Reset (`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks` + `apps/mobile`)

- **Live `Steer` and `Queue`**:
  - Add oRPC endpoints: `runs.steer({ runId, message })` and `runs.queueFollowUp({ runId, message })` (verify Workspace ownership and `running` status, persist audit messages);
  - Add WS `S → R` messages: `run.steer { run_id, steer_id, message }` and `run.queue { run_id, queue_id, message }` (dispatched only to Runners advertising `run_steer: true`; sync `fixtures/ws-messages.json`);
  - When the executor supports streaming session input, `steer` injects course correction immediately into the active turn, while `queue` automatically starts a follow-up turn once the current turn finishes, producing the final combined Diff and check results.
- **Auto-wait and resume on subscription quota reset**:
  - In `crates/runner/src/executor/`, detect explicit rate-limit / usage-limit reset responses (containing a clear reset timestamp within a safe cap such as 6 hours), emit an `agent.status` waiting event, sleep until reset, and automatically resume once (always cancellable via `cancel`, bounded by total `run` timeout and cancellation signals; verified via short-duration mocks in unit tests).

### 2.4 High-Leverage Client Polish (Desktop Open Local Worktree + Common BYOK Provider Presets)

- **Desktop one-click open local Worktree / branch**:
  - Add optional `openLocalPath?: (target: { projectId: string; branch?: string; runId?: string }) => Promise<void>` to `HostProvider` in `packages/blocks/src/host.tsx`;
  - `apps/desktop/src-tauri` resolves paths strictly from local bound project configs (**never trusting arbitrary absolute paths from frontend or server**) and opens the branch/Worktree in the OS file manager or configured editor (Cursor / VS Code / Zed / Terminal); hidden automatically on Web where not provided.
- **Common BYOK model provider presets (`packages/blocks/src/console/settings-credentials.tsx` + `apps/api/src/settings/`)**:
  - Add one-click presets in the "Add Model Credential" form populating recommended `baseUrl` and default rate references per the finalized decisions.

## 3. Acceptance Criteria

1. `ARCHITECTURE.md` is updated with the new `approvalKind`, `flow_mode`, `run.steer` / `run.queue`, and `capabilities` fields.
2. `packages/protocol/fixtures/ws-messages.json` covers all new WS messages and fields, with bidirectional TS (Zod) + Rust (serde) contract tests green.
3. `crates/runner` unit tests cover:
   - Permission diff preview extraction, deny `note`, and `agent_question` answer forwarding;
   - Idempotent handling of `steer` / `queue` directives;
   - Mock quota-limit detection → short reset wait → automatic resume, plus immediate termination if `run.cancel` arrives while waiting.
4. `apps/api` unit tests cover:
   - Creating all three interactive approval cards, denying with notes, multi-select answers, and cross-workspace authorization rejection;
   - Validating all three `flowMode` values and rejecting `runs.steer` / `runs.queueFollowUp` when not in `running`.
5. `apps/desktop`: `cargo check` / `cargo test` pass, and local path opening rejects unbound projects and path injection attempts.
6. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export are green.
