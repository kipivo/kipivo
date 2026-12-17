# Durable plan tasks · Local verification

**2026-12-16 to 2026-12-17 · Next · macOS 26.5.1 arm64 · Apple M5 Pro**

[Resume decision](../adr/0010-durable-plan-tasks.md) · [Replay decision](../adr/0011-plan-replay.md) · [Runtime contract](../task-execution.md) · [Acceptance cases](../plans/task-execution.md#acceptance-cases)

## Original resume qualification

The candidate starts at `5e42152`. The design is `37db6d1`. The first five work packages are `b0d8e8a`, `4424819`, `f8ee2f8`, `8e15719` and `6d9ca4d`. The sixth adds the checks here, rollout switches, a second local settlement attempt and stricter dispatch checks. The original qualification used disposable Next profiles and synthetic model responses. The package retains the repository version 0.1.23. No release was published.

The root workspace check passed all 14 tasks. `go test -count=1 ./...` and `go vet ./...` passed. The race detector passed for the agent, SQLite and desktop packages. All 64 Playwright cases passed with the web sign-in test routed to a disposable in-memory PGlite API on a separate loopback port.

## Execution evidence

The vectors count new model dispatches for A, B, C and D in that order. A, B and D are independent. C requires A and B. The [work tests](../../internal/agent/work_test.go), [checkpoint tests](../../internal/agent/task_checkpoint_test.go), [resume tests](../../internal/agent/task_resume_test.go) and [SQLite tests](../../internal/storage/sqlite/tasks_test.go) use the local Go owner and temporary SQLite files.

| Cases   | Observed result                                                                                                                                                                                                                                                                                                  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01–T03 | Normal `[1,1,1,1]`, rate limit `[1,1,0,1]`, continuation `[0,1,1,0]`. The second run references A and D with zero new charges. C sees the saved A and fresh B. Five calls and two sibling reports remain.                                                                                                        |
| T04     | A child exited on the first committed request event before dispatch. After open, zero tokens were spent and all four jobs were eligible.                                                                                                                                                                         |
| T05–T06 | One child exited after two results committed while B was in flight. The next exited after accepting continuation and before redispatch. Reopening twice sent nothing. A and D remained readable. B required a fresh acknowledgement. The final dispatch vector was `[0,1,1,0]`.                                  |
| T07–T08 | Exiting after the fourth commit or the report delta allowed local assembly with no model calls. A failed step event write rolled back the body, usage and completion. No dependent request ran.                                                                                                                  |
| T09–T11 | Concurrent equal requests returned one attempt. Conflicting confirmations and competing new IDs did not duplicate work. A changed Bot, plan, graph, endpoint, recreated provider or stale selection invalidated review. A branch change during execution preserved the new selection, draft and previous answer. |
| T12–T13 | A cancelled B with a late response required both confirmations. A stop at the last message prevented successful publication. A 20,000-token cap retained 6,000 after the first run, including the 2,000-token uncertain reservation. The next two calls left 7,000. An exhausted budget blocked new calls.       |
| T14–T15 | Wrong ownership, altered bodies, missing IDs, a relaxed join threshold and a changed join recipient were rejected. A manually checked A added no input to C. The v16 upgrade created zero tasks for old runs.                                                                                                    |
| T16–T17 | Reconciliation kept one terminal event. Deletion during continuation was rejected or skipped. Idle bulk deletion removed access to results and preserved a second conversation. A direct call deletion failed. A single conversation deletion removed linked rows and left no foreign key violations.            |
| T18–T19 | All 16 independent 128 KiB results succeeded. At 128 KiB plus one byte, none were saved. Paging respected multibyte boundaries. Existing chat, parallel work, tool, delegation and scheduler tests passed.                                                                                                       |

The process-exit tests use deterministic callbacks and `os.Exit` in disposable children. They cover abrupt loss without deferred cleanup. The following set passed 20 consecutive runs.

```sh
go test -count=20 -run 'TestTaskCancelledBranchAndActiveDeletion|TestCancelParentAtLastParallelDelta|TestPlanProcessLoss|TestCheckpointCommitFailure|TestResumeOnlyMissingPlanSteps|TestTaskResumeSelectionAndGuard/concurrent|TestResumeAssemblyOnly' ./internal/agent
```

## Desktop and transports

- **Local bridge and daemon.** [Direct Chat](../../apps/desktop/task_bridge_test.go) and [local RPC](../../apps/desktop/daemon_test.go) exercised all five operations. A failed task with no report remained visible. Repeating a confirmed request returned one accepted run. Wrong owners and excessive page sizes were rejected. The existing GUI disconnect and reconnect test retained the daemon workspace.
- **Browser.** [Playwright](../../e2e/desktop.spec.ts) exercised the generated client with fixture responses. Escape dismissed only the top dialog. Space selected each required acknowledgement. Enter submitted the review. A lost reply reused the request ID. Opening another conversation cleared the previous result. The no-bridge preview and existing recovery tests also passed.
- **Native development.** A temporary SQLite credential store, loopback account fixture and one failed offline plan exercised the actual MyGo bindings. The retry was disabled until confirmation. The history refreshed to attempt 2 with one saved step. The step body was readable.
- **Packaged WebView.** Built locally with `bun run build`. The 124.5 MB app identified as `com.kipivo.desktop` and passed `codesign --verify --strict --deep`. The 37.3 MB DMG had SHA-256 `a8d13db5c83c8d55dd2d329885a5503bffe5ad7e86f3af63ed586d79e629f9ea`. The app loaded `mygo://localhost/login` with the dev server and fixture service stopped. With a disposable Keychain and a loopback account fixture it opened `mygo://localhost/`. The offline model finished a reviewed retry. The report opened and the previous attempt remained read-only.

## Local measurements

Run the [benchmark](../../internal/agent/task_benchmark_test.go) with `go test -run '^$' -bench BenchmarkDurablePlan -benchtime=20x ./internal/agent`. Each open, first list and preview column reports p50 / p95 in milliseconds for 20 fresh connections on a warm filesystem. Open covers SQLite initialization and recovery checks. The list requests 20 headers. The preview includes local Pi planning for a stopped run with all step outputs saved.

| Profile                           |        Open |  First list |       Preview | Step commit | DB / WAL (KiB) |
| --------------------------------- | ----------: | ----------: | ------------: | ----------: | -------------: |
| Empty conversation                | 1.46 / 2.22 | 0.20 / 0.25 |             — |           — |      492 / 805 |
| Four 1 KiB steps                  | 1.62 / 3.98 | 0.22 / 0.41 | 19.58 / 48.15 | 0.15 / 0.77 |    520 / 1,404 |
| Sixteen 128 KiB steps             | 1.43 / 2.54 | 0.24 / 0.27 | 34.37 / 52.00 | 0.70 / 4.60 |  8,768 / 6,466 |
| Four steps plus 999 older headers | 1.92 / 2.79 | 0.32 / 0.35 | 22.33 / 23.14 | 0.25 / 0.64 |  1,764 / 2,829 |

Step timings cover one setup run per profile, so the upper percentile is the slowest of four or sixteen samples. Each includes the transaction, writer wait, call ledger, result and events. The DB size is measured after close and the WAL before close. The history fixture uses interrupted attempts with no graph. These measurements are local diagnostics.

## Replay verification

Replay landed in `561afff`. These local checks cover the `39d0b4a` checkout and the resume-kind correction. The earlier packaged and daemon evidence above covers the original resume path. See [R01–R08](../plans/task-execution.md#replay-qualification) for outstanding work.

- **Changed inputs.** [Agent tests](../../internal/agent/task_replay_test.go) recorded `[0,1,1,0]` new calls after editing B and `[0,0,1,0]` after removing B and its dependency edge. A duplicate replay returned the same run. The new sibling resolved the revised plan. A changed goal failed preview.
- **Mixed attempts.** A two-step plan initially ran A and D. The user changed D to B. B hit a rate limit during replay and succeeded on resume. Before the correction, the third attempt inherited `replay`. With the correction, `TestResumeAfterReplayRecordsResumeAttempt` passed ten consecutive runs. History retained `start → replay → resume`, the same revised plan and one call each for A and D. B had two calls including the rejected request. The fix applies to new attempts and leaves historical rows untouched.
- **Storage.** The [v17 upgrade fixture](../../internal/storage/sqlite/tasks_test.go) retained a run link, artifact and checkpoint in v18, accepted a replay row and reported zero foreign key violations with enforcement enabled.
- **Desktop.** The [Tasks bridge](../../apps/desktop/task_bridge_test.go) rejected replay in a locked workspace and accepted the revised plan in the active workspace. The [browser tests](../../e2e/desktop.spec.ts) exercise replay submission, delayed and conflicting receipts, stale selections and pinned event pagination with fixture bindings.

Reproduce the focused checks from the repository root with disposable fixtures.

```sh
go test -count=10 ./internal/agent -run '^TestResumeAfterReplayRecordsResumeAttempt$'
go test -race -count=1 ./internal/agent ./internal/storage/sqlite ./apps/desktop -run 'Replay|Resume|TaskBridge|TaskSettlementFaults|TaskCancelDuringHandoff|TaskRecoveryRejectsLiveWorker'
bun run playwright test -g 'Plan history'
```

## Desktop bridge regression

Run the [loopback HTTP test](../../apps/desktop/task_bridge_test.go) with the [operation checks](../../apps/desktop/bridge_operations_test.go) and the [daemon reconnect test](../../apps/desktop/daemon_test.go). This uses a disposable workspace, an in-memory credential store and the streaming OpenAI-compatible adapter. No external provider account is required.

```sh
go test -race -count=1 ./apps/desktop -run 'TaskBridge|BoundChatAndTasks|Operations|NeverBroadenCancellation|BridgeZeroValues|ConversationListDefaultPage|DaemonAccountAndGUIReconnect'
```

`TestTaskBridgeParallelResumeAndReplayUsage` waits until both independent steps reach the server and rejects one request with HTTP 429. Their dependent step must remain blocked. Resume issues two requests. Editing the second step and replaying issues two more. Expect six call headers and five measured responses totaling 100 input and 20 output tokens. Check any retained budget separately. The task and chat receipts must identify the same run at each attempt.

## Live plan check

On 2026-12-16, `bun run test:model:tasks` passed against the configured OpenAI-compatible model on the `39d0b4a` checkout with the local resume fix. The [test](../../apps/cli/pi_tasks_test.go) used the Go host, Pi worker, streaming adapter and a temporary SQLite workspace. The seven billable requests contained synthetic data. Peak concurrency was three.

| Attempt | New calls [A, B, C, D] | Observation                                                                                                                                     |
| ------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Start   | `[1,1,1,1]`            | A, B and D committed. The child process exited after C returned and before its result transaction.                                              |
| Resume  | `[0,0,1,0]`            | Two recovery passes kept C uncertain. Submission without acknowledgement failed before dispatch. Confirming C reused the three saved artifacts. |
| Replay  | `[0,1,1,0]`            | Editing B recomputed B and C. C received A and the revised B. A and D retained their original producer.                                         |

Repeating each continuation request returned the same run. Reused steps added zero tokens and emitted no usage events. The old and revised reports retained their respective merged codes.

The adapter reported **1,120 input + 146 output = 1,266 tokens**. The test saved counts separately before process exit so it could observe C's 200 tokens even though the host lost that result. The six committed calls matched their usage events and checkpoint charges for **1,066 tokens**. The interrupted call kept its **1,187-token reservation** with no fabricated usage. The task therefore consumed **2,253 of 20,000 budget tokens**. These are observations from one pass. The test checks the accounting relationships on each run. Provider invoices were outside this check.

### Automatic output and recovery

On 2026-12-17 the same seven-call check ran with automatic model output and a 20,000-token plan budget in the Next checkout. Before the fix, a lost merge retained all 19,472 tokens left after the three roots and blocked preview. The [updated allocator](../../internal/agent/capacity.go) leaves a recovery share available under an explicit plan budget.

The rerun reached three concurrent calls and produced the same start, resume and replay counts shown above. The adapter reported 1,120 input and 246 output tokens. The disposable test process observed 213 of those tokens on the interrupted merge. The host recorded 1,153 tokens from six committed receipts and retained 9,736 tokens for the uncertain call. The task ledger charged 10,889 of 20,000 tokens. The retained amount is a budget precaution. It does not measure the provider's charge.

## P0 verification

The P0 checks ran on 2026-12-16 and 2026-12-17 in the Next checkout on macOS arm64 with temporary profiles. The live model sample above predates these checks. The new tests use the offline adapter or a loopback streaming fixture. They exercise no billable provider.

| Boundary                                                        | Local evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Detached commands](../../apps/desktop/detached_test.go)        | Six submissions with the same ID produced one conversation, run and model call. An invalid model left no conversation. A changed Bot or budget failed. A [lost acknowledgement](../../internal/agent/detached_test.go), restart, deleted receipt and competing new intent retained distinct outcomes. A failure before commit and exit before launch each made zero calls.                                                                                                                                                |
| [Independent readers](../../apps/desktop/wake_stream_test.go)   | Two socket readers observed the same cursor. A reader attached between commit and worker registration also received the terminal event. A stalled reader, ring overrun, remount, duplicate wakeups, a lost terminal hint and a reset converged through committed reads. [Storage tests](../../internal/storage/sqlite/events_test.go) check event count, encoded bytes, an oversized event and missing sequences.                                                                                                         |
| [R06–R07](../../internal/agent/task_restore_test.go)            | Reordering, insertion, manual completion and editing caused 1, 1, 2 and 3 calls respectively with the same response text. Ancestors, siblings, broken parent chains, changed goals and stale confirmations failed. Saving a restored revision produced no call. Four concurrent confirmations across two IDs admitted one intent.                                                                                                                                                                                         |
| [R08](../../internal/agent/task_restart_replay_test.go)         | A subprocess exited after restoring a removed uncertain step, during replay dispatch and before the next resume could redispatch. The fifth attempt finished with two new calls and 2,291 lifetime budget tokens in this fixture. The previous answer no longer hides the accepted revision after restart. [Budget checks](../../internal/agent/task_resume_test.go) block resume and replay when the next request cannot fit.                                                                                            |
| [Workspace and trace](../../internal/agent/task_center_test.go) | Checked tied timestamps, filtered pagination, deletion of the boundary row, bulk deletion, stale cancellation, a missing report, uncertain steps, reopened waves, gaps and producer links. Both header readers exclude a result whose producer lost its completion receipt. [Daemon forwarding](../../apps/desktop/daemon_test.go) checks the owner on all task reads and mutations. The [upgrade fixture](../../internal/storage/sqlite/tasks_test.go) carries existing results through v18–v20 and checks foreign keys. |
| [Compare](../../internal/agent/task_replay_test.go)             | Observed `[0,1,1,0]` after editing B and `[0,0,1,0]` after removing B and its edge. Removed results remain accessible on the old side. Comparison preserves the selection and spends nothing. [Browser coverage](../../e2e/desktop.spec.ts) keeps a draft in another conversation while inspecting, comparing and restoring.                                                                                                                                                                                              |

**Concurrency.** The full Go suite passed with the race detector. A targeted 25-round run with the race detector covered handoff before worker registration, a stalled subscriber and racing replay confirmations. The handoff regression originally observed only the admission event. It now verifies all sequences through cancellation.

**Packaged transport.** Built the local arm64 bundle and verified its `com.kipivo.desktop` identifier and deep signature. An isolated home, disposable Keychain and loopback account service let the separate window request a session. The built CLI recovered a receipt by UUID, verified a matching intent and rejected malformed, missing and conflicting prior requests. A temporary RPC client exercised the packaged daemon, including independent watches, owner rejection, receipt recovery after restart, four offline calls followed by two on replay, duplicate confirmation, comparison and restore. A second fixture used an OpenAI-compatible loopback stream. It lost B, removed B, restored its plan, then terminated the daemon after restore and during both replay and resume. The fifth attempt finished with two calls reporting 38 input and 8 output tokens. All attempts accounted for 12,673 budget tokens including retained reservations. A separate exhausted 1,024-token task rejected both previews without another request. These totals depend on the fixture and model settings.

**Dialog recovery.** One browser run lost both the confirmation and its parent history dialog on Escape. Nesting the React dialog roots gives the top dialog ownership of dismissal. The history and Task Center tests passed six repetitions each, including a three-level restore flow. Session revocation cleared the open comparison and result text.

**Browser and API.** The final full run passed all 72 Playwright cases, including the opt-in E19 account flow. It used an isolated PostgreSQL 17 `kipivo_test` database after two migration passes and the PostgreSQL API suite. The test used IPv6 loopback on port 3001 with a temporary Vite proxy because the normal IPv4 listener was occupied.

### P0 measurements

Run from the repository root on the same host.

```sh
go test -p=1 -count=2 -run '^$' -bench 'BenchmarkConversationSnapshot|BenchmarkEventWrites' -benchtime=40x ./internal/chat ./internal/storage/sqlite
go test -count=3 -run '^$' -bench 'BenchmarkDurablePlan/history' -benchtime=20x ./internal/agent
```

- [Snapshots](../../internal/chat/snapshot_benchmark_test.go) returned 200 messages and 100 usage events. For 100 turns with 100 text chunks per turn, the first read after reopening took 1.585–1.681 ms. Warm p95 was 1.400–1.425 ms. Reopening leaves the filesystem cache warm.
- [Event writes](../../internal/storage/sqlite/events_test.go) used 40 transactions of 102 rows per variant. The partial index occupied 4,096 bytes for this sample. Mean transaction time was 1.016–1.017 ms with the index and 0.944–1.010 ms without it. The sample measures local cost and cannot predict sustained throughput.
- [Workspace headers](../../internal/agent/task_benchmark_test.go) over 1,000 tasks took 5.637–5.835 ms p50 and 5.766–6.174 ms p95 for the first 20 rows in three consecutive runs. A separate run during browser checks recorded 9.416 ms p95, also below the 100 ms local target. These are Go and SQLite times excluding bridge transfer and rendering.

## Release limits

The native checks exercised packaged RPC and window startup. The browser tests exercised the UI with a fixture bridge. The entire failure matrix has yet to run through native window controls, on Linux or against sustained live provider traffic. Cold filesystem performance and signed distribution outside this machine remain unverified. Keep resume and replay manual and scoped to interactive text plans. See the [operational switches](../runtime.md#durable-plan-attempts) and [rollback notes](../plans/task-execution.md#rollout-and-rollback).
