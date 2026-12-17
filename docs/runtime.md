# Run lifecycle and IPC

**Run contract.** The [Go manager](../internal/agent/manager.go) exposes `WatchRun` internally. The [desktop bridge](../apps/desktop/src/features/chat/bridge.ts) implements the same subscription pattern with `chatRunEvent` and `readRunPage`. The [generated client](../apps/desktop/src/mygo.gen.ts) defines the callable API. The lifecycle below includes [pending recovery work](../ROADMAP.md#conversation-recovery).

The [Pi execution decision](adr/0008-pi-and-daemon.md) covers the worker protocol, skill selection, [Pi tool plugins](plugins.md), MCP and daemon lifecycle.

## One turn, one owner

The Go run manager owns a cancellable context for each active run. A view detaches its own subscription when it navigates away. Stop and [application quit](plans/0.1.1.md#shutdown-and-approval-expiry) have separate responsibilities.

```mermaid
sequenceDiagram
    participant UI as Desktop view
    participant Go as Go run manager
    participant DB as SQLite
    participant P as Provider
    UI->>Go: StartRun(requestId, conversationId, revision, intent)
    Go->>DB: Commit input and queued run together
    Go-->>UI: runId
    Go->>Go: Select ancestry and budget for this model
    Go->>P: Start generation
    UI->>Go: WatchRun(runId, afterSeq)
    Go-->>UI: Replay committed updates, then follow
    P-->>Go: Text chunks
    Go->>DB: Commit a batch and advance seq
    Go-->>UI: Text update with seq
    Note over UI,Go: A reload detaches the subscriber
    UI->>Go: Chat.Query with conversation.get and withComposer
    Go-->>UI: Consistent snapshot and cursor
    UI->>Go: WatchRun(runId, cursor)
    Go->>DB: Commit last text and final state
    Go-->>UI: Remaining updates and terminal event
```

## Proposed bridge

The desktop uses separate [Chat](../apps/desktop/chat_operations.go) and [Tasks](task-execution.md#desktop-contract) bindings. Each domain exposes `Query` for local reads and `Invoke` for commands. The [TypeScript client](../apps/desktop/src/features/chat/bridge.ts) pairs each operation key with its input and result types from MyGo. For example, `chatClient.query("conversation.get", { conversationId, withComposer: true })` sends one named payload. The reply uses the same key, including for an empty list, an empty receipt or a zero count.

The [page gate](../apps/desktop/session_gate.go) and daemon share a [typed route table](../apps/desktop/workspace_rpc.go). Only the GUI can take notification focus. The transport supplies the context and validates the number and types of positional arguments. The embedded owner and daemon validate one recognized operation before dispatch. This includes [catalog commands](../apps/desktop/catalog_bridge.go). Both reject unknown operation names, case variants and duplicate keys. A successful zero value retains its operation key through both JSON encoders. The page cannot supply a Go method name, profile or store. The [provider bridge](../apps/desktop/provider_bridge.go) handles credentials separately.

| Chat binding              | Operations                                                                          | Contract                                                                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Query`                   | `conversation.list`, `conversation.get`                                             | Page summaries in activity order with pinned conversations first. Return the cleanup count on the first page. Read the selected path, branch state, decisions, cursors and requested composer together. |
| `Query`                   | `messages.search`, `conversation.preview`, `context.preview`                        | Search within the selected scope or preview a conversation or draft context locally.                                                                                                                    |
| `Query`                   | `model.calls`, `model.call`, `model.limits`                                         | Page call headers, fetch an individual context snapshot on demand or read parallelism limits.                                                                                                           |
| `Query`                   | `run.receipt`                                                                       | Check a lost reply by conversation and request ID. An empty string means no matching interactive receipt. Never retry a conflicting request through this lookup.                                        |
| `Invoke`                  | `conversation.create`, `conversation.update`, `branch.select`                       | Return the new conversation with an empty composer. Apply supplied title and pin fields together. Check the expected revision for branch selection.                                                     |
| `Invoke`                  | `answer.edit`, `draft.save`, `attachment.add`, `attachment.remove`, `cleanup.retry` | Use `null` to revert a local answer overlay and an explicit empty string to clear a draft. Keep managed file cleanup separate from database commits.                                                    |
| `Invoke`                  | `conversation.intent`, `model.configure`                                            | Intent suggestions can spend model tokens. Validate parallelism limits in Go.                                                                                                                           |
| `Invoke`                  | `run.cancel`, `branch.cancel`                                                       | Stop the specified run or one call within it. A missing call ID cannot escalate a branch request to a whole-run stop.                                                                                   |
| `BulkDeleteConversations` | One or more conversation IDs                                                        | Skip active runs and commit idle deletions together. Report [file cleanup](storage.md#data-lifecycle) separately.                                                                                       |
| `StartRun`                | Request ID, conversation, selection revision, intent and model                      | Resolve the input branch in Go and return a durable run ID.                                                                                                                                             |
| `ReadRunPage`             | Run ID and exclusive `afterSeq`                                                     | Replay committed events with a cursor. Go subscribers use `WatchRun` to replay and follow.                                                                                                              |
| `ResolveToolApproval`     | Pending call and decision                                                           | Go retrieves the original proposal and validates its scope.                                                                                                                                             |

Pass the page's abort signal through MyGo call options for replaceable reads and advisory model calls. The [daemon](../apps/desktop/daemon.go) injects the socket request context in the same leading position as MyGo. Contexts never travel in the JSON arguments. Closing a panel can cancel that read. An admitted run keeps its own lifetime and requires an explicit stop.

Open a conversation with `withComposer=true` only when restoring the editor. Refresh run state with `false` to preserve unsaved edits. The plan controls and attempt history share one `Tasks.Query` result for `state` for the current conversation and selection revision. Plan changes invalidate that read.

[Schedule overviews](../apps/desktop/schedules_bridge.go) return notification settings and the latest status per schedule. Only expanded schedules and a notification target include recent history. [Inbox pages](../internal/storage/sqlite/inbox.go) read up to 25 filtered results, the next-page flag and the global unread count from one SQLite snapshot. Filtering the inbox does not refresh the schedule list. A completed occurrence wakes both views through `schedule:changed`, even when system notifications are disabled. A lost watch cursor refreshes both views without replaying old OS notifications.

Use a new request ID for a new user intent. Retry a lost response with the same ID and identical input. The service checks for the existing request **before** checking for a busy conversation. Changing the input under the same key returns a conflict. Enforce one active run per conversation initially, including time spent waiting for approval.

Deduplicate before checking the selection revision so a retry can succeed after the first write advanced it. For a new request, reject a stale revision with `STALE_SELECTION`. The [branch contract](conversations.md) defines immutable parents and regeneration. The caller cannot supply a trusted trigger. The interactive bridge and scheduler set it independently.

### Catalog commands

The [settings panels](../apps/desktop/src/features/skills/useCatalog.ts) share a typed `invoke` scoped to the selected Bot and catalog. For example, `invoke("skills.bind", { name, version, mode: "manual" })` sends that Bot ID and one named payload to [`Automations.Invoke`](../apps/desktop/catalog_bridge.go). The generated MyGo types define the available commands and their arguments. The embedded owner and daemon apply the same workspace checks and Go dispatch.

| Catalog | Commands                                               | Checks                                                                                                              |
| ------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Skills  | `skills.install`, `skills.bind`, `skills.remove`       | Match the reviewed package hash and previous version. Bind the exact version in disabled, manual or automatic mode. |
| Plugins | `plugins.install`, `plugins.bind`, `plugins.remove`    | Recheck the reviewed source and tool definitions. Enabling a version requires a separate Bot action.                |
| MCP     | `servers.discover`, `servers.enable`, `servers.remove` | Discover a disabled catalog on a loopback endpoint. Change or remove only the selected Bot's server ID.             |

The dispatcher rejects empty and ambiguous commands before mutation. It cannot address other Go methods. Inspection, credentials, approvals and run submission retain their own bindings. Installing or removing a package affects the profile. Activation applies to one Bot.

A successful command returns the affected list for the selected Bot, including an empty array after the last removal. The read follows the commit and may include newer changes. A `refreshFailed` response means the write committed. Retry only the corresponding list read. A lost reply also requires reconciliation before another action.

## Durable plan attempts

The [plan owner](../internal/agent/task_checkpoint.go) commits a checkpoint
for each step before publishing the result to a dependent step. The task spans
attempts. A run owns one attempt, its events and its model calls. Reopening the
profile reconciles dispatched calls with no recorded outcome as uncertain.
The user can [review the latest attempt](parallel.md#resume-an-interrupted-plan)
before creating another run. Resume finishes a pinned revision.
[Replay](adr/0011-plan-replay.md) recomputes affected steps when the plan
changes but the goal stays the same. Both actions share the original
question and task budget. The desktop and optional daemon use the same
[Tasks binding](../apps/desktop/task_bridge.go) and session checks.
`Tasks.PreviewAttempt` and `Tasks.SubmitAttempt` both require an explicit
`resume` or `replay` mode. An explicit request conflict takes precedence
over a receipt lookup by ID. A lost reply can still be reconciled.

Set `KIPIVO_DISABLE_PLAN_TASKS=1` on the owner process to suspend new plan
tasks. Set `KIPIVO_DISABLE_TASK_RESUME=1` to suspend both resume and replay.
Restart the owner to apply a change. Both switches preserve historical reads,
original receipts and startup reconciliation. They leave ordinary sends and
regeneration available. See [ADR 0010](adr/0010-durable-plan-tasks.md).

## Requests within a run

Capture the Bot revision, model, [capabilities](providers.md) and input path at acceptance. Build [bounded context](context.md) for each provider request. A complete tool proposal goes through [policy](permissions.md#grant-identity). Only a permitted result or a structured denial can feed the next iteration. Check cancellation, time, step and size budgets before any new dispatch.

Record [per-request usage and run timings](observability.md) independently from UI subscriptions. A restored stream cannot start provider traffic. Preserve the [error code](errors.md) on failure without exposing the upstream response.

## State transitions

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Running
    Queued --> Failed
    Queued --> Cancelled
    Queued --> Interrupted
    Running --> WaitingApproval
    Running --> Blocked
    WaitingApproval --> Running
    WaitingApproval --> Failed
    WaitingApproval --> Cancelled
    WaitingApproval --> Interrupted
    Running --> Completed
    Running --> Failed
    Running --> Cancelled
    Running --> Interrupted
```

- **Queued** means the user intent and initial `run.started` event are durable. The event marks acceptance. Start provider traffic only after the worker claims the run. A failed claim can settle directly from **Queued** to **Failed**. Measure provider latency from the actual model call.
- **Running** covers model streaming and permitted tool execution. A tool proposal passes through [policy](permissions.md) before dispatch.
- **WaitingApproval** applies whenever at least one tool call in the current batch awaits a user decision. Track per-call states (`Proposed`, `WaitingApproval`, `Running`, `Completed`, `Denied`, `Expired`, `Uncertain`) independently so parallel proposals never lose individual status. While the run is in **WaitingApproval**, suspend all **new** tool dispatch and follow-up model requests; any already-dispatched in-flight call may finish or be cancelled. Transition back to **Running** once every pending approval in the batch is resolved, or to **Failed** on an unrecoverable storage error while persisting a decision. A refusal or timeout becomes a structured tool result the model can handle. Repeated proposals still consume the step budget.
- **Blocked** is a terminal scheduled outcome for an operation without a dedicated grant. Record the reason and occurrence. A later policy change cannot replay it automatically.
- **Completed**, **failed**, **cancelled**, and **interrupted** are also terminal. Serialize transitions per run and commit each with its event. A late provider callback cannot overwrite a terminal state.
- A process restart marks any previously active work interrupted after the new process has exclusive ownership. Offer a new linked run. Never infer that an operation with an unknown external outcome failed safely.

## Delivery and recovery

[Settlement](../internal/agent/settlement.go) retries a failed terminal write once. The previous-status check prevents a duplicate terminal record after a lost acknowledgement. If the write still fails, the owner checks durable state, interrupts any unfinished run and replays only the unpublished tail. A persistent storage failure requires recovery when the profile next opens. This path never retries a provider or tool call.

A durable update carries `runId`, a monotonic `seq` scoped to that run, a kind and a typed payload. Examples include `run.started`, `message.appended`, `tool.requested`, `approval.required`, `tool.finished` and `run.completed`. A message update can reference a saved part and its new byte range. Keep raw prompts and credentials out of event metadata.

1. [Commit each update](../internal/agent/run_events.go) with its events and sequence in the same transaction. A pending approval and the transition to waiting become visible together. A failed commit stops execution before another model or tool dispatch.
2. Register a notification listener before reading the backlog. Read committed events after the cursor in order. Treat notifications as wake-ups to drain the store again. This closes the gap between replay and live updates.
3. The view applies each sequence once. Drop duplicates. On a gap, retry from the last applied cursor. If the cursor is outside retained history, fetch a fresh snapshot atomically with its cursor.
4. Coalesce in-process notifications independently for each watcher. Local RPC v5 readers use a position in the current mount’s 128-slot ring. An overrun or remount requests a refresh. Keep slow WebView writes outside database transactions and execution locks.
5. On a terminal event, close the stream. If it disconnects unexpectedly, refresh the snapshot before deciding whether to reconnect.

The [desktop reader](../apps/desktop/src/features/chat/useRunSubscription.ts) drains pages of at most 64 events and 256 KiB of encoded events. Apply contiguous deltas only to the selected pending reply. An oversized event, a sequence gap, another message, a status change or a different selection revision triggers snapshot recovery. The snapshot filters usage, tool and approval records in SQL and reads the actual cursor in the same transaction. The [sidebar](../apps/desktop/src/features/conversations/conversation-list.ts) coalesces conversation and run changes. Text deltas stay with the active reader. See [delivery bounds](adr/0022-event-delivery.md#reader-bounds).

[Detached runs](adr/0021-command-admission.md) use a client-generated request ID before submission. The owner commits the new conversation, message, queued run and first event together. The original receipt remains available for read-only reconciliation while that history exists. An unknown receipt requires a fresh user decision.

### Worked reconnect

The restored snapshot includes text through sequence 12. The run manager commits updates 13 and 14 before the view attaches. The view asks for updates after 12, applies 13 and 14 once, ignores a duplicate 14, then applies 15. If 16 is missing and 17 arrives, it requests the gap before rendering 17. Only a new intent starts another run. The existing run may still need multiple model calls.

## Cancellation and failure

Stop scheduling work as soon as cancellation wins the transition. Invalidate pending approvals, signal in-flight adapters, persist available text and record whether an external result is unknown. Cancellation cannot undo a completed external action. If completion committed first, return that final state to the caller.

Expose stable error categories such as busy, unavailable provider, invalid credentials, timeout, storage failure, and stale approval. Keep partial content visible. A failure to persist a transition stops further dispatch. Surface a storage error and recover from the last committed state on reopen. Avoid automatic retries after ambiguous provider acceptance or any externally visible action.

See [storage transactions](storage.md#transaction-boundaries) and [verification scenarios](verification.md#planned-acceptance-tests).
