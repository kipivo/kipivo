# Durable plan tasks, artifacts and checkpoints

**Next · 2026-12-16 · SQLite v20** · [ADR 0010 · Resume](adr/0010-durable-plan-tasks.md) · [ADR 0011 · Replay](adr/0011-plan-replay.md) · [Delivery and acceptance](plans/task-execution.md) · [Current parallel behavior](parallel.md)

A task should retain completed work across a rate limit, process exit or failed report assembly. On return, the user can inspect the saved text, review exactly what each model will receive and choose whether to finish the missing steps. The [verification record](verification/task-execution.md) covers interactive text plans. Users can also [replay an edited plan](#replay-across-revisions) within the same task. The [workspace Task Center](adr/0012-workspace-task-center.md) lists attempts across conversations, opens traces and compares results. Independent publication, scheduled plan attempts and tool recovery remain proposals.

[User experience](#user-experience) · [Current code](#current-code) · [Identity and state](#identity-and-state) · [SQLite schema](#sqlite-schema) · [Commit boundaries](#commit-boundaries) · [Resume algorithm](#resume-algorithm) · [Replay](#replay-across-revisions) · [Desktop contract](#desktop-contract) · [Data lifecycle](#data-lifecycle)

## User experience

The first release covers interactive text-only plans started through **并行任务 → 执行计划**. Consider a proposal review with four steps. A estimates cost, B assesses delivery risk, C recommends an option using A and B, and D checks formatting independently. A, B and D can run together.

```text
Proposal review · Attempt 1 · Partially complete               2 of 4 saved
  A  Cost estimate       Saved                     View result
  B  Delivery risk       Rate limited              Retry available
  C  Recommendation      Waiting for B
  D  Formatting          Saved                     View result

Review before continuing
  Reuse A and D                                   No new calls
  Retry B, then run C if B succeeds               At most 2 new calls
  C receives results from A and B                 Selected primary model
  Budget 20,000 tokens                            6,000 counted · 14,000 left

  [Inspect calls]                                 [Continue remaining steps]
```

The amounts are illustrative. The partial answer stays available. The next answer is a sibling under the same user input. If B may have reached the provider before the connection broke, identify B separately and explain that another request could incur a second charge. Require explicit confirmation for each uncertain call. Reopening or dismissing the review sends zero requests.

- Keep the same verified workspace, conversation, question, Bot and recipient set. Resume uses the pinned plan. Replay requires a same-goal descendant of the latest pinned plan. Saving a plan alone creates no task.
- Reuse only complete, committed results. Never infer missing text, restore a partial stream or retry automatically.
- Keep ordinary chat, regeneration, comparison, synthesis, assistance, routing, schedules and Bot handoffs on their current paths. [Later phases](plans/task-execution.md#later-phases) cover independently retained work, schedules and tools.

## Current code

The table compares the original `5e42152` implementation with the boundaries introduced for durable tasks.

| Existing boundary                                                                                                          | Baseline behavior                                                                                                                                                                                 | Change for plan tasks                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [Plan service](../internal/agent/task.go) and [storage](../internal/storage/sqlite/context.go)                             | The nearest ancestor supplies the plan. Saves append revisions and assign or validate step IDs.                                                                                                   | Pin `(conversation_id, anchor, revision)`. Preserve the user's manual `Done` choices.                               |
| [Admission](../internal/agent/admission.go) and [run schema](../internal/storage/sqlite/schema.go)                         | A unique request ID deduplicates admission before busy and selection checks in the transaction. One active root is allowed per conversation.                                                      | Resume the original input. Distinguish attempts explicitly because regeneration also uses `previous_run_id`.        |
| [Pi scheduler](../tools/pi-parallel.ts) and [Go validator](../internal/agent/work.go)                                      | Up to 16 steps run in waves of at most four. Positions start at one. Pi requires every unfinished predecessor of a plan step.                                                                     | Go requires `MinResults` to equal the number of effective plan dependencies. Preserve the separate synthesis rule.  |
| [Wave runner](../internal/agent/wave.go) and [result assembly](../internal/agent/work.go)                                  | The owner receives results individually. `answers` and `rendered` live in memory until the combined message. Partial success can produce `run.completed`.                                         | Commit each result on arrival. Make only committed outputs available to dependents. Track task progress separately. |
| [Call records](../internal/agent/model_calls.go) and [budget](../internal/agent/capacity.go)                               | `StartCall` commits before dispatch. `EndCall` stores metadata and can log after a failed retry. Reservations live in memory.                                                                     | Make plan completion atomic and mandatory. Link each `work_…` timeline ID to the actual model request ID.           |
| [Workspace startup](../internal/workspace/runtime.go) and [reconciliation](../internal/agent/lifecycle.go)                 | Exclusive open reconciles calls and runs before loading saved providers and recovering schedule occurrences.                                                                                      | Reconcile step outcomes on this path. Never initiate a resume on open.                                              |
| [Tasks bridge](../apps/desktop/task_bridge.go) and [subscription](../apps/desktop/src/features/chat/useRunSubscription.ts) | MyGo and the daemon share the same task operations. Wakeups trigger ordered reads. Existing `TaskState` returns plans and memory candidates through `loadTask`, which rejects busy conversations. | Add dedicated read operations that work during execution and after zero-answer failures.                            |

### Ownership and data flow

```mermaid
flowchart TB
    UI["Desktop review and task details"] --> Gate["Tasks binding in a verified workspace"]
    Gate -->|In process or local RPC| Owner["Go Manager"]
    Owner -->|Bounded projection| Pi["Pi scheduler"]
    Pi -->|Proposed graph| Owner
    Owner -->|Validated jobs| Dispatch["Go budget, capacity and dispatch"]
    Dispatch -->|Task, goal, step and direct inputs| Model["Selected model"]
    Model --> Dispatch
    Dispatch -->|Return results to the run owner| Commit["Go result and event commit"]
    Owner -->|Admission and recovery| DB[("Profile SQLite")]
    Dispatch -->|Register before sending| DB
    Commit --> DB
    Commit -->|Notify after commit| UI
    DB -->|Snapshots, cursors and artifacts| Gate
```

Preserve [workspace isolation](adr/0007-account-workspaces.md) and [Pi and daemon ownership](adr/0008-pi-and-daemon.md). The tray process and optional daemon run the same Go service. Only the writer holding the profile lock can reconcile work. Pi receives the mode, task text, recipient count and [`policyPlan` projection](../internal/agent/policy.go) without stable IDs, anchors or revisions. Go controls credentials, artifact access, budgets, authorization and writes. The first release needs no new worker frame or service.

## Identity and state

| Object     | Identity and lifetime                                                                          | Invariant                                                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task       | One `task_id` per original user message in its conversation                                    | A fresh plan send creates a new task even if the text matches. Continuing preserves the task ID.                                                                        |
| Plan       | Existing `task_plans` composite key with an empty root anchor                                  | Different tasks may pin the same revision. Checked steps contribute no result. Execution never changes checkboxes.                                                      |
| Attempt    | `task_runs` links a root run to an increasing `attempt_no` starting at one                     | Continue only from the latest attempt. Set `runs.previous_run_id` to that attempt. Ordinary regeneration stays outside the chain.                                       |
| Checkpoint | `(run_id, step_id)` with the original position                                                 | Each eligible step records state, call, budget, input digest and artifact reference. A wave controls concurrency only.                                                  |
| Artifact   | Immutable `artifact_id`. A logical version uses task ID, step ID and producing attempt number. | Step artifacts store original text. A report uses an empty step ID and references the original answer. Reuse keeps the producer's version, so version numbers may skip. |
| Model call | Existing `model_calls.id`                                                                      | Each step in one attempt can dispatch at most once. Reuse, blocked dependencies and cancellation before dispatch create no new call.                                    |

```mermaid
erDiagram
    CONVERSATION ||--o{ TASK : owns
    USER_MESSAGE ||--o| TASK : starts
    TASK ||--|{ TASK_RUN : attempts
    TASK_PLAN ||--o{ TASK_RUN : pins
    RUN ||--o| TASK_RUN : executes
    TASK_RUN ||--o{ CHECKPOINT : records
    TASK_RUN ||--o{ ARTIFACT : produces
    CHECKPOINT }o--o| ARTIFACT : references
    CHECKPOINT |o--o| MODEL_CALL : dispatches
    ARTIFACT |o--o| ASSISTANT_MESSAGE : report
```

### Task progress

Derive progress from the latest attempt, run state, step counts and report reference. This avoids synchronizing a second mutable `tasks.status`. Apply the first matching row below. Count only steps left unchecked in the pinned plan.

| Condition                                                                             | Display                            | Action                                                                            |
| ------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------- |
| Active run                                                                            | Queued or running with saved count | Inspect or cancel. Reject another resume or replay.                               |
| Cancelled run                                                                         | Stopped                            | Require explicit restart of stopped work, including shutdown cancellation.        |
| Unresolved external outcome                                                           | Review required                    | Show the destination and link to the original call. Confirm each possible resend. |
| Every step succeeded or was reused and a report committed with successful termination | Complete                           | Inspect versions or preview an edited plan for replay.                            |
| All results available without a successful report                                     | Ready to assemble                  | Build locally with zero model calls.                                              |
| At least one successful or reused result                                              | Partially complete                 | Preview remaining work even when the run status is `completed`.                   |
| Any other terminal outcome                                                            | Interrupted or failed              | Explain the cause and allow a fresh eligibility check.                            |

Missing sources, version conflicts, revoked access or insufficient budget can block the action. A stopped run with uncertain calls requires both restart and uncertainty confirmation. A cancelled branch needs its own restart choice. [Graceful shutdown](../internal/agent/runner.go) requests cancellation. A crash leaves active runs for startup reconciliation. A rate limit describes an individual request.

### Step transitions

```mermaid
stateDiagram-v2
    [*] --> pending
    [*] --> reused : Verified at admission
    pending --> dispatched : Reservation and StartCall commit
    pending --> failed : Preparation failed
    pending --> blocked : Missing prerequisite
    pending --> cancelled : Stopped before dispatch
    dispatched --> succeeded : Complete result committed
    dispatched --> failed : Definite failure
    dispatched --> cancelled : No outstanding uncertainty
    dispatched --> uncertain : Acceptance or result unknown
```

`dispatched` marks the local boundary. The provider may still have received nothing. A pending step in an interrupted run has no dispatch record. Reconcile at startup, then treat ended attempts as read-only. A timeout, broken stream, cancellation or local write failure alone cannot establish that the provider did nothing.

## SQLite schema

[SQLite migration 17](../internal/storage/sqlite/schema.go) adds four local tables. Keep the per-account `kipivo.db` under `com.kipivo.desktop`. Use the existing [transactional migrations, WAL and foreign keys](../internal/storage/sqlite/store.go). Leave PostgreSQL, authentication, Keychain and the read-only CLI path unchanged.

Migration 18 rebuilds `task_runs` to admit `replay` alongside `start` and `resume` and recreates the plan index. It preserves existing rows, checkpoints and artifacts. The migration runner temporarily disables foreign key enforcement on its single connection, runs `foreign_key_check` inside the transaction and restores enforcement after the rebuild. The [upgrade test](../internal/storage/sqlite/tasks_test.go) opens a populated v17 profile.

The following DDL shows the core tables introduced through v18. The [Go migrations](../internal/storage/sqlite/schema.go) are authoritative. Version 19 adds the partial snapshot event index. Version 20 adds the workspace creation-time index, `task_plan_restores` and `task_step_origins`. Both header readers and the trace use `task_saved_steps` to require a matching successful producer and model call. The `task_step_history` and `task_unknown_calls` views resolve restored IDs to their original identities and locate unresolved dispatches. Prior charges remain on the original checkpoints.

```sql
CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  input_message_id TEXT NOT NULL UNIQUE,
  token_limit INTEGER NOT NULL CHECK (token_limit BETWEEN 0 AND 100000000),
  created_at TEXT NOT NULL,
  UNIQUE (id, conversation_id),
  FOREIGN KEY (conversation_id, input_message_id)
    REFERENCES messages(conversation_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_tasks_history ON tasks(conversation_id, created_at DESC, id DESC);

CREATE TABLE task_runs (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('start', 'resume', 'replay')),
  plan_anchor TEXT NOT NULL,
  plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
  selection_revision INTEGER NOT NULL,
  policy_version INTEGER NOT NULL,
  targets BLOB NOT NULL,
  graph BLOB,
  UNIQUE (task_id, run_id),
  UNIQUE (task_id, attempt_no),
  CHECK ((kind = 'start') = (attempt_no = 1)),
  FOREIGN KEY (task_id, conversation_id)
    REFERENCES tasks(id, conversation_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, plan_anchor, plan_revision)
    REFERENCES task_plans(conversation_id, anchor, revision)
);
CREATE INDEX idx_task_runs_plan
  ON task_runs(conversation_id, plan_anchor, plan_revision);

CREATE TABLE task_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  producer_run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  body TEXT,
  message_id TEXT UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  UNIQUE (producer_run_id, step_id),
  UNIQUE (task_id, step_id, id),
  FOREIGN KEY (task_id, producer_run_id)
    REFERENCES task_runs(task_id, run_id) ON DELETE CASCADE,
  CHECK (
    (step_id <> '' AND message_id IS NULL AND body IS NOT NULL
     AND length(CAST(body AS BLOB)) BETWEEN 1 AND 131072)
    OR (step_id = '' AND body IS NULL AND message_id IS NOT NULL)
  )
);

CREATE TABLE task_checkpoints (
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL CHECK (step_id <> ''),
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 16),
  state TEXT NOT NULL CHECK (state IN (
    'pending', 'dispatched', 'succeeded', 'reused',
    'failed', 'blocked', 'cancelled', 'uncertain'
  )),
  branch_id TEXT UNIQUE,
  model_call_id TEXT UNIQUE REFERENCES model_calls(id) ON DELETE NO ACTION,
  input_hash TEXT CHECK (input_hash IS NULL OR length(input_hash) = 64),
  artifact_id TEXT,
  reserved_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  charged_tokens INTEGER NOT NULL DEFAULT 0 CHECK (charged_tokens >= 0),
  error_code TEXT,
  PRIMARY KEY (run_id, step_id),
  UNIQUE (run_id, position),
  FOREIGN KEY (task_id, run_id)
    REFERENCES task_runs(task_id, run_id) ON DELETE CASCADE,
  FOREIGN KEY (task_id, step_id, artifact_id)
    REFERENCES task_artifacts(task_id, step_id, id),
  CHECK ((state IN ('succeeded', 'reused')) = (artifact_id IS NOT NULL)),
  CHECK (state NOT IN ('succeeded', 'reused') OR input_hash IS NOT NULL),
  CHECK (state NOT IN ('dispatched', 'succeeded', 'uncertain')
         OR (model_call_id IS NOT NULL AND input_hash IS NOT NULL)),
  CHECK (state NOT IN ('pending', 'blocked', 'reused') OR model_call_id IS NULL),
  CHECK (model_call_id IS NOT NULL OR (reserved_tokens = 0 AND charged_tokens = 0))
);
CREATE INDEX idx_task_checkpoints_budget ON task_checkpoints(task_id, run_id);
CREATE INDEX idx_task_checkpoints_artifact
  ON task_checkpoints(task_id, step_id, artifact_id);
```

### Storage invariants

Keep `ON DELETE NO ACTION` on the call reference. SQLite checks this immediate constraint at the end of the statement. Deleting a conversation in one statement cascades to both calls and checkpoints. Deleting just a referenced call must fail to preserve the evidence and charge. See [SQLite foreign key actions](https://www.sqlite.org/foreignkeys.html#fk_actions).

- Composite foreign keys reject references to another task or step. Go must also verify conversation ownership, user input role, Bot, trigger, plan, call owner and report producer in the transaction. A successful step references its own result. A reused step references a verified earlier producer in the same task. Expose no operation that edits historical bodies.
- Store ordered, versioned JSON in `targets`. Include provider and model IDs, destination fingerprint, capability revision, counter, context window, configured output limit and reviewed prices. Derive the fingerprint in Go from the local configuration identity, normalized endpoint and credential reference. Store no key, raw credential reference or request body in this snapshot. Give the built-in fixture a distinct identity. Provider IDs can be recreated.
- A null `graph` means no valid graph has committed. Write the graph once with all checkpoint rows. Include format version, ordered waves, position-to-ID mapping, direct dependencies, thresholds, target indices, instruction digests and routing policy version. Never reconstruct a graph or missing body from historical Markdown.
- Read the task text from the original user message and the goal and steps from `PlanVersion`. Require nonempty valid UTF-8 without NUL, bounded to 128 KiB per result as in [`workCall`](../internal/agent/work.go). Hash the exact text supplied to downstream steps. At most 16 new bodies add roughly 2 MiB per attempt before messages, events, indexes and WAL. Reuse adds references only.
- A report resolves original `message_parts` in order, ignoring display-only `local_edit`. Preserve partial-result notices. Do not independently index, export, notify or inject step bodies. Text included in the combined answer follows normal history, search and context behavior.
- Leave historical runs readable without backfilling tasks. Require a fresh save to assign valid IDs to old steps with missing or duplicate IDs. Never substitute positions for persistent identity. See [rollback](plans/task-execution.md#rollout-and-rollback) before raising `user_version`.

## Commit boundaries

Use the existing [`runWave`](../internal/agent/wave.go) owner. Each child owns its input, call and return value. The run owner serializes result commits, event sequences, `answers` and the combined message. Use transaction-scoped repositories inside `WithinTx`. The store has one connection, so querying through the outer store from the transaction can wait indefinitely for that connection.

### Write order

| Boundary                | Atomic writes                                                                                                                                                                                                                                                                                                               | Outside the transaction                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| T0 · Accept             | A fresh send inserts the user message, updates selection, clears its matching draft and creates the task. Every action inserts `runs`, `task_runs` and `run.started` at sequence 1. Resume and replay seed the reviewed graph and checkpoint references. Replay can anchor a revised plan and select the original question. | Resolve models before admission and verify configuration identity inside the transaction. Transfer ownership to `launchRunWorker` after commit. |
| T1 · Pin graph          | Write the validated graph and all pending rows once. For an inherited graph, compare without overwriting.                                                                                                                                                                                                                   | Pi proposes the graph. Go verifies dependencies, routes, thresholds, instruction digests and policy version before dispatch.                    |
| T2a · Prepare           | Assign `branch_id` to jobs that need execution and append `tool.requested`.                                                                                                                                                                                                                                                 | Reserve in plan order and acquire capacity. A timeline proposal alone is insufficient evidence of dispatch.                                     |
| T2b · Register dispatch | Check the running attempt, sources, recipient and remaining budget. Commit `StartCall`, `pending → dispatched`, request ID, input digest and reservation together.                                                                                                                                                          | Children may each perform this short transaction without allocating event sequences. Send only after commit and a cancellation check.           |
| T3 · Finish one step    | Commit the call outcome, budget settlement, any artifact, checkpoint state, applicable `run.usage`, `tool.finished` and `last_seq` together.                                                                                                                                                                                | Release model capacity first. Publish events and populate in-memory answers only after commit. Settle failed calls without a success artifact.  |
| T4 · Append answer      | Reuse the message, position, selection and `message.appended` transaction in `appendAssistantDelta` with a selection guard.                                                                                                                                                                                                 | Assemble verified results in plan order. Preserve the cancellation window after the final message and before terminal commit.                   |
| T5 · Settle run         | Commit run status, message completion state and terminal event. Create a report reference only on successful termination with an answer. Include progress counts for partial reports.                                                                                                                                       | Notify after commit. An accepted stop prevents publishing a successful report. Surface storage failure.                                         |

Three implementation changes protect those boundaries.

1. [`preparedCall.dispatch`](../internal/agent/model_calls.go) ends ordinary calls. Plan calls return their outcome to the owner for T3. Keep existing completion behavior for other modes. Require exactly one affected row from the conditional `EndCall` update. Avoid an earlier best-effort finish.
2. Use the [run event writer](../internal/agent/run_events.go) for checkpoints and [terminal settlement](../internal/agent/settlement.go) for the final report. Allocate candidate sequences locally, append through `tx.Runs()` and advance the in-memory sequence only on commit. Preparation failure, missing dependencies and cancellation before dispatch need a local outcome without a fabricated call.
3. Preserve [`activeRun` cancellation arbitration](../internal/agent/active_run.go). Completion and branch cancellation compete for one registration. Stop new dispatches on root cancellation, wait for in-flight work and keep committed artifacts. Hold no `ar.mu` during SQLite operations or while waiting for children. On a T3 storage error, stop dispatch, cancel siblings and drain their results. Classify uncommitted dispatches conservatively.

Retry only the local transaction on persistence failure. If commit acknowledgement is ambiguous, inspect the step key, call ID and artifact digest first. Never repeat a model call to repair persistence. If the owner cannot settle the run, surface storage unavailability and preserve the records for the next exclusive open.

### Recovery on open

[`sqlite.Open`](../internal/storage/sqlite/store.go) acquires the writer lock and marks leftover running model calls interrupted. Extend [`Manager.RecoverInterrupted`](../internal/agent/lifecycle.go) to reconcile checkpoints in its per-run transaction. Also check for residual dispatched rows under terminal runs after an earlier storage failure. Preserve existing terminal events. Load providers and recover schedule occurrences in their usual order. Repeating recovery must cause no model or tool calls.

| Last reliable fact                             | Display after open      | On explicit continuation                                                                         |
| ---------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| T0 did not commit                              | No accepted task        | The original send can retry with the same request ID.                                            |
| T0 committed with no graph                     | Awaiting planning       | Replan only after verifying configuration and absence of dispatches.                             |
| T1 or T2a committed without `StartCall`        | Pending                 | Schedule normally with no historical reservation.                                                |
| T2b committed without T3                       | Uncertain               | Keep the reservation and require confirmation even if the crash might have preceded network I/O. |
| T3 succeeded while a sibling was running       | Saved result available  | Verify and reuse the artifact. Classify each sibling independently.                              |
| B was rate limited and other branches finished | Partial result          | Show retry timing when available. Require confirmation before a new request.                     |
| All steps committed before T4                  | Ready to assemble       | Create a new run and assemble locally with zero model calls.                                     |
| T4 committed before T5                         | Interrupted answer      | Preserve that answer and create a new sibling on continuation.                                   |
| T5 committed but acknowledgement was lost      | Existing terminal state | Return the same run for the same request. Replay after the cursor without adding any work.       |

Keep `WAL` and `synchronous=NORMAL`. The first qualification covers process exit, reopen and failed local transactions. Power loss requires separate durability testing. A local transaction cannot guarantee exactly-once execution by an external provider.

## Resume algorithm

### Review and admission

```mermaid
sequenceDiagram
    actor U as User
    participant C as Tasks
    participant M as Go Manager
    participant S as SQLite
    participant P as Pi
    U->>C: Inspect remaining work
    C->>M: PreviewTaskResume
    M->>S: Read latest attempt, plan, results and calls
    M->>M: Check sources, recipients, reuse and budget
    M-->>U: Show dispatches, uncertainty and remaining budget
    U->>C: Confirm continuation
    C->>M: ResumeTask with request ID and preview digest
    M->>S: Deduplicate, then validate the latest attempt
    alt Identical accepted request
        M-->>C: Return existing run ID
    else Changed review or missing confirmation
        M-->>C: Reject and request a new preview
    else Eligible new request
        M->>S: T0 commit linked run and inherited rows
        opt Some steps require model calls
            M->>P: Recompute and verify the pinned graph
            M->>M: Execute only the outstanding steps
        end
        M->>S: Commit answer and terminal state
        M-->>C: Wake the existing event reader
    end
```

1. **Resolve the source.** Read from the mounted profile. Check conversation, original user message, Bot identity and revision. Require the selected leaf to be the original input or an answer directly produced by a task attempt. Require the same effective plan anchor and revision. For a later follow-up, offer an explicit return with `exact_endpoint`. Never move the selection during preview or include later messages.
2. **Build the preview.** Read the latest attempt, original input, plan, artifacts and budget in a short transaction. Resolve the adapters and ask the local Pi worker for the graph outside the transaction. Check the hashes and saved configuration against the same snapshot as the artifact references. Avoid provider discovery and generation. If the original graph is absent and no dispatch exists, use a fresh local Pi policy session for planning and verify again at T1. A missing graph alongside a dispatch record requires investigation.
3. **Bind the review.** Compute `previewHash` over a versioned canonical representation of task ID, source run, selection and plan revisions, graph, recipients, ordered artifact digests, jobs, risk items and budget. Explain those fields to the user. Go verifies permission independently. Reject missing or extraneous confirmations.
4. **Deduplicate twice.** After the session gate, check `clientRequestId` before expensive preflight. Use a distinct `resume/v1` fingerprint covering operation, task, source run, preview digest, selection revision and normalized confirmations. An identical request returns its existing run even if selection has advanced. Reject a changed request under the same key. Recompute the preview on a miss. In T0 check deduplication again before busy, revision, source and budget checks. Preserve legacy `StartRun` fingerprints.
5. **Serialize admission.** Require `sourceRunId` to be the latest eligible terminal attempt. The unique attempt number and existing `idx_runs_one_active_per_conversation` protect concurrent submissions. Use the original `input_message_id`, set `previous_run_id` and inherit verified artifact references directly from their producers. Preserve drafts. Skip skill selection, new user messages and grant inheritance. An immediate second crash must preserve inherited results.
6. **Revalidate before sending.** Check current routes, destinations and capabilities again for each new model call. In T2b verify the configuration through transactional repositories. Use the pinned adapter and its bound credential reference. Stop if the destination changed. When only assembly remains, use a local Go path through T4 and T5 without acquiring model capacity or opening a fake call.
7. **Publish a sibling.** Append under the original user input. T0 records the post-admission selection revision. Update selection and `lastSelectedChildId` at T4 only if the selection revision still matches. Every branch change increments this revision. [Branch selection](../internal/chat/impl.go) can change during a run. In that case preserve the user's choice and link to the saved answer from task details.

### Reuse rules

A client request ID deduplicates an operation. The input hash identifies a reusable result. The artifact digest checks content integrity. Use fixed, versioned fields, unambiguous canonical encoding and ordered arrays. Hash the exact UTF-8 bytes supplied to the model with no additional case, whitespace or punctuation normalization.

```text
artifactDigest = SHA256(result bytes used by dependents)
inputHash = SHA256(encode(
  "plan-node/v1", taskID, inputMessageID, botID, botRevision,
  stableStepID, semanticPolicyVersion, jobInstructions,
  destinationFingerprint, modelSpec, SHA256(renderedInput),
  orderedDirectDependencyIDs
))
```

Exclude attempt IDs, wave numbers, prices, timestamps, display state and random request IDs. The [input hash](../internal/agent/task_checkpoint.go) includes dependency positions and text through the rendered input. Verify each artifact digest separately. Resume checks exact plan identity. Replay compares effective inputs across revisions. Keep the actual budget-clamped output limit in the call snapshot. A changed remaining balance alone cannot invalidate a complete result. Reject truncated, empty, oversized or malformed responses and any plan response without a verified successful stop.

Map positions from Pi to local step IDs through the pinned plan. Preserve positions in `workPlan.input` even when jobs are removed from a wave.

```text
for node in validatedGraph.topologicalOrder:
    if any direct dependency needs execution:
        mark node as waiting for fresh dependencies
    else if previous.state in {succeeded, reused}:
        load artifact by task + step + artifact ID
        verify producer, content digest, original input hash and allowed recipient
        if verification fails: stop preview and explain the mismatch
        else: seed answers and rendered output, keep original artifact ID
    else:
        classify for dispatch, explicit review or blocking

for wave in validatedGraph.waves:
    remove verified reuse entries without changing original positions
    mark missing dependencies blocked before preparing any provider call
    execute remaining jobs through the existing bounded wave runner
    use only committed results to form the next wave
```

All effective direct dependencies must succeed. Preserve the original exclusion of manually checked steps. Changing a reused step to `Done` would drop its result and could change routing. Keep unrelated and indirect results out of the request.

If a second attempt ends before an uncertain request is resent, follow the step's attempt history to its most recent dispatch. Retain the risk until a new dispatch occurs. A previous confirmation cannot authorize a later attempt. Carry forward branch cancellation reasons as well. Stop on corruption, missing provenance or a changed digest. Keep readable results and offer a separate new task. A mismatch must never trigger an unreviewed paid fallback.

### Budget and capacity

Apply an optional `tokenLimit` to **the entire plan task across starts, resumes and replays**. Show this at first send and continuation. Zero remains unlimited. Other modes retain per-run limits. A new request ID cannot reset spending. If the budget runs out, allow reads and local assembly. New spending requires a deliberate new task.

| Point         | Accounting under a cap                                                                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start attempt | Initialize `tokenBudget.spent` from all prior `charged_tokens` on this task. Never sum paged call lists or rendered events.                                                                         |
| Prepare       | Use [`reserveBounded`](../internal/agent/capacity.go) in plan order. Refund in-memory reservations cancelled before T2b.                                                                            |
| T2b           | Check durable headroom again. Set `reserved_tokens = charged_tokens = reservation` before any provider I/O.                                                                                         |
| T3            | Replace the charge with valid, complete reported usage. Keep reservations for missing, estimated or unknown usage. Refund fully if no dispatch occurred. Record overruns and stop further requests. |
| Reuse         | Add zero reservation, charge or calls. Refer to historical spending without repeating `run.usage`.                                                                                                  |
| Resume        | Remaining tokens equal `max(0, token_limit - sum(charged_tokens))`. Retain the original uncertain charge and account for any confirmed resend separately.                                           |

For automatic output on a budgeted plan, divide the balance by the number of calls still being prepared in the wave plus one. Subtract the estimated input and bound the output by the available context. The extra share stays unspent so a missing receipt can leave room for a confirmed retry. Only dispatched calls incur a durable charge. A small balance or an overrun can still prevent another call. The minimum dispatch allowance and the total remaining budget still apply. Manual limits keep their existing order of reservation. Without a budget, an automatic model leaves the output limit to the provider.

Tasks created under the previous implicit 4,096-token fallback keep that pinned limit on resume and replay when the model revision, destination and every other capability still match. Changing an explicit setting still invalidates the review.

For unlimited tasks, store a zero reservation and keep measured usage in `model_calls`. Display unknown usage explicitly. Keep reserved tokens separate from provider billing. Deduplicate by actual call ID and calculate estimated currency amounts only from reviewed prices and reliable usage. Keep global, provider and model limits in `callPool`. Release slots when the provider stream ends. Reuse, review and result commits require no model capacity.

## Replay across revisions

[Replay](../internal/agent/task_replay.go) shares resume's selection, configuration, budget, cancellation and admission checks. It also accepts a fully completed source attempt. Use the latest terminal attempt in the current task. The original input or a direct answer produced by this task must be selected.

1. **Select the revision.** Read the effective saved plan through the selected branch. Require a strict descendant of the latest pinned `(anchor, revision)` pair, the same goal throughout the path and at least one unchecked step. Follow stored links within this conversation at preview and admission. Reject missing links, cycles and paths longer than 1,024 inspected revisions.
2. **Compute the work.** Ask Pi for the edited graph and validate it in Go. Match the latest attempt's successful or reused checkpoints by stable step ID. Rebuild the input using verified direct dependencies. A missing predecessor, changed input hash or new step leaves the job pending. A corrupt artifact or invalid producer fails review. Removed and manually completed steps supply no text.
3. **Confirm.** Include only pending steps in the list of possible resends and stopped steps. Retain charges from all attempts. Check that a budgeted task can afford at least one ready job when new calls are needed. Bind the plan, graph, recipients, reused digests, risks and spend to `replay-preview/v1`. Deduplicate with `replay/v1`, distinct from resume.
4. **Commit.** Recheck the preview and confirmations in T0. If the edited plan has a different anchor from the original question, save a revision on that question with the edited version as its parent. Select the original question in the same transaction unless it is already selected. This prevents the plan on a previous answer from shadowing the new revision. Use the resulting selection revision to guard publication. A crash before the first reply now leaves the committed plan reachable. Pin the resulting key on the `replay` attempt. A later `ResumeTask` pins the same key and writes `resume`. Both publish sibling answers under the same question.
5. **Retain history.** A recomputed step produces a new artifact. [HistoryConsistent](../internal/storage/sqlite/tasks.go) verifies each original producer and checks the hash of any artifact still referenced by the latest attempt. After replay, a superseded or removed result can remain solely in history.

In the [four-step example](#user-experience), editing B reruns B and C while preserving A and D. Deleting B and changing C to depend on A alone reruns only C. Once reviewed, C still reruns if a newly generated B happens to match its previous text. See [replay qualification](plans/task-execution.md#replay-qualification) for local evidence and rollout limits.

### Explicit restore

[Restore](../internal/agent/task_restore.go) starts from the latest eligible question or answer. The user chooses an older attempt of the same task and reviews its plan alongside the current plan. Go binds the two plan keys, source attempts and selection to a preview hash. On confirmation, Go checks the source again in the save transaction. The new revision points to the current head as its parent and records the historical source separately. A reintroduced step gets a fresh ID with a durable link to its previous identity. Its uncertain dispatch still requires acknowledgement before a resend.

Restore changes no message selection, grant, spending or attempt. Replaying the saved revision requires a separate review and confirmation. A change of goal requires a new task.

## Desktop contract

[Tasks](../apps/desktop/task_bridge.go) shares the current workspace's manager and store with Chat. The [session gate](../apps/desktop/session_gate.go) covers both embedded execution and [daemon forwarding](../apps/desktop/daemon.go). Both discard the workspace on sign-out. The page cannot select a profile, supply a trigger, write checkpoints or substitute results.

The [Tasks client](../apps/desktop/src/features/tasks/bridge.ts) sends one operation and its typed payload through `taskClient.query` or `taskClient.invoke`. Each reply uses the same operation key. The four preview and confirmation methods remain separate so neither a generic command nor a missing mode can authorize reviewed work.

| Tasks binding and operation            | Inputs                                                                                                              | Output and limits                                                                                                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Query` · `state`                      | Conversation ID and selection revision                                                                              | Read the plan and memory candidates once for the controls and history. Only available while idle.                                                                                                                                |
| `Query` · `plans`                      | Conversation ID and one or two anchor and revision pairs                                                            | Load pinned versions in one transaction on demand. Preserve order, duplicates and a null slot for a missing version. Never substitute the current plan.                                                                          |
| `Query` · `history`                    | Conversation ID, cursor, limit and optional task and run IDs                                                        | Read a page of headers and the selected attempt in one snapshot, including neighbors, steps, usage and cursor. Default to 20 headers, cap at 50. Default to the latest attempt. Reject a pinned run if its task leaves the page. |
| `Query` · `workspace`                  | Bot, conversation, state, half-open creation time range, cursor and limit                                           | Return up to 50 headers, 20 by default, ordered by creation time and ID descending. Include the report message ID for navigation. Omit bodies. A cursor survives deletion of its boundary row.                                   |
| `Query` · `inspect`                    | Conversation, task and run IDs                                                                                      | Read the pinned graph, neighbors, calls, usage, result references and first event page in one snapshot. Omit prompts, raw payloads and result bodies.                                                                            |
| `Query` · `trace`                      | Same IDs, exclusive `after` and inclusive `through`                                                                 | Read further pages of up to 64 metadata rows under the first page's high-water mark. Flag missing ranges.                                                                                                                        |
| `Query` · `compare`                    | Conversation, task and two attempt numbers                                                                          | Compare two terminal attempts. Two zeros select the latest terminal pair. Include actual reuse, effective dependency changes, calls and cumulative spending.                                                                     |
| `Query` · `artifact`                   | `conversationId, taskId, artifactId, offset, limit`                                                                 | Verify ownership and digest. Return text, provenance and next byte offset. Default to 32 KiB, cap at 64 KiB. Split on UTF-8 boundaries and reject invalid offsets.                                                               |
| `Invoke` · `plan.save`, `plan.suggest` | Conversation ID, selection revision and either a plan or a provider and model                                       | Save the validated plan or request a suggestion. Only the suggestion can contact a model.                                                                                                                                        |
| `Invoke` · `memory.review`             | Conversation ID, revision, candidate and explicit acceptance flag                                                   | Validate the candidate and record the user's decision.                                                                                                                                                                           |
| `Invoke` · `cancel`                    | Conversation, task and displayed run IDs                                                                            | Verify the latest attempt and cancel that exact active run only.                                                                                                                                                                 |
| `PreviewAttempt`                       | Explicit `resume` or `replay` mode and `TaskResumeSource` with conversation, task, source run and expected revision | Return the preview hash, reuse, planned work, recipients, risk items and remaining budget. Replay reviews the edited plan. Preview cannot change selection or dispatch.                                                          |
| `SubmitAttempt`                        | The same mode and `ResumeTaskInput` with source, preview hash, request ID and exact confirmations                   | Return `taskId, runId, attemptNo`. Recheck the mode-specific plan, preview, artifacts and original budget. A request ID cannot be reused across modes.                                                                           |
| `PreviewRestore`                       | Latest `TaskResumeSource` plus a historical run ID                                                                  | Return both plan versions and the confirmation hash.                                                                                                                                                                             |
| `RestorePlan`                          | Same source and confirmation hash                                                                                   | Save and return the new plan revision without dispatch.                                                                                                                                                                          |

Use [existing error categories](../internal/apperr/apperr.go). On `RUN_BUSY` open the active run. On `STALE_SELECTION` refresh the branch. On `REQUEST_CONFLICT` distinguish a changed review from a reused request ID with different inputs. Use `CONTEXT_CHANGED` for invalidated sources or destinations and `CONTEXT_OVERFLOW` with `work.token_limit` for insufficient budget. Stop dispatch on `STORAGE_UNAVAILABLE`. Reveal no information about objects in another account.

### Go boundaries

- Expose `Tasks() TaskRepository` on both [`storage.Store` and `storage.Tx`](../internal/storage/store.go). Implement it in `internal/storage/sqlite/tasks.go`. Expose conditional operations such as `CreateAttempt`, `BindGraph`, `Dispatch`, `Finish`, `Reconcile` and `Artifact`. The service composes transactions. Repositories perform no network calls or nested transactions.
- In `internal/agent` use `task_resume.go` and `task_replay.go` for preview and admission, `task_checkpoint.go` for commits and recovery, and `task_artifact.go` for verified reads. Reuse `runAdmitter` checks, `runLaunch` lifetime and `runWave` ownership. The separate command preserves the existing `normalizeStartRunInput` restrictions on interactive work.
- Run `bun run generate` after changing bindings. Inspect `mygo.gen.ts` and update the gateway, types and doubles. Ship matching desktop and daemon versions. Show a version error when an older owner lacks the operation. Keep the CLI's scheduled permission scope unchanged.

### Views and events

1. Keep `StartRun` in the [parallel dialog](../apps/desktop/src/features/chat/parallel-dialog.tsx). Explain text-only execution, destinations, checked steps, retention and the cumulative budget. Keep regeneration separate.
2. Add execution history to the [task panel](../apps/desktop/src/features/chat/task-panel.tsx). Expand attempts, inspect step bodies and compare partial and complete reports. Link [call details](../apps/desktop/src/features/chat/model-calls.tsx) by actual request ID. A reused row links to its producer.
3. Extend `run.started` with optional `taskId, attemptNo, sourceRunId`. Add `stepId, modelCallId, artifactId` to `model_work` events where available. Omit the real call ID before registration. Display reuse from task details without fabricating tool events. Add progress counts and an optional report ID to the terminal event. Preserve final `message.appended` delivery. Keep new metadata free of result bodies.
4. Continue [wakeups and replay](../apps/desktop/src/features/chat/useRunSubscription.ts) with `runId + seq` deduplication. Drive `useTaskDetail` from the existing subscription and its reconciled snapshots. The workspace list and explorer independently reconcile on focus, reconnect and a five-second safety timer. Preserve the shared recovery read for a lost final wakeup. Refresh selected details only when relevant. Discard stale responses. Refresh the list on terminal events, reconnect, conversation entry and restart, including attempts with no answer. Reuse the request ID after a lost response. Change it when the confirmed intent changes.
5. Show the upper bound on new calls and which dependencies each recipient will receive. Disable submission until all confirmations are present. Clear details, cached bodies and previews on account lock or switch. Preserve browser and prerender fallbacks with no new file route. Pass data and actions into shared UI through props.

## Data lifecycle

| Risk                                | First release safeguard                                                                                                                                                                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wrong Bot, account or branch        | Resolve the current workspace and exact task and step. No global lookup by digest. Viewing another branch cannot change accepted inputs.                                                                                                              |
| Treating results as instructions    | Supply predecessor text as untrusted data in the existing structured plan input. Artifacts cannot activate skills, grant tools or run scripts. Use the [Markdown rendering boundary](../apps/desktop/src/features/chat/markdown-body.tsx).            |
| Sign-out, revocation and deletion   | Drain work on profile close. Make the [active check and delete](../internal/storage/sqlite/conversations.go) atomic for single and bulk deletion. Delete the task and its artifacts with the conversation. Never rebuild deleted content from events. |
| Diagnostic disclosure               | Record counts, durations, byte sizes, enumerated states and redacted errors only. Exclude inputs, artifact text, full hashes, paths, tool arguments and credentials from diagnostics, test snapshots, builds and cloud storage.                       |
| Repeated spending or stale approval | Bind each continuation to current review. Retain uncertain reservations. Never transfer one-time permissions. Preserve prior attempts, drafts and stop decisions.                                                                                     |
| Storage growth                      | Read headers for lists and page the bodies. Measure body and database growth separately. Define retention and revocation before introducing independent deletion or sharing.                                                                          |

A future recurring task can group multiple periods, each with its own input snapshot and budget. A separately published artifact needs explicit version, recipient, excerpt and revocation rules. Tool recovery needs verifiable operation outcomes and fresh authorization. The [delivery plan](plans/task-execution.md#later-phases) tracks each extension independently.
