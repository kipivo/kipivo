# Durable plan tasks · Local verification

**2026-12-16 · Next · macOS 26.5.1 arm64 · Apple M5 Pro**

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
- **Desktop.** The [Chat bridge](../../apps/desktop/task_bridge_test.go) rejected replay in a locked workspace and accepted the revised plan in the active workspace. All four [Plan history browser tests](../../e2e/desktop.spec.ts) passed against fixture bindings, including replay submission and delayed resume receipts.

Reproduce the focused checks from the repository root with disposable fixtures.

```sh
go test -count=10 ./internal/agent -run '^TestResumeAfterReplayRecordsResumeAttempt$'
go test -race -count=1 ./internal/agent ./internal/storage/sqlite ./apps/desktop -run 'Replay|Resume|TaskBridge|TaskSettlementFaults|TaskCancelDuringHandoff|TaskRecoveryRejectsLiveWorker'
bun run playwright test -g 'Plan history'
```

## Live plan check

On 2026-12-16, `bun run test:model:tasks` passed against the configured OpenAI-compatible model on the `39d0b4a` checkout with the local resume fix. The [test](../../apps/cli/pi_tasks_test.go) used the Go host, Pi worker, streaming adapter and a temporary SQLite workspace. The seven billable requests contained synthetic data. Peak concurrency was three.

| Attempt | New calls [A, B, C, D] | Observation                                                                                                                                     |
| ------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Start   | `[1,1,1,1]`            | A, B and D committed. The child process exited after C returned and before its result transaction.                                              |
| Resume  | `[0,0,1,0]`            | Two recovery passes kept C uncertain. Submission without acknowledgement failed before dispatch. Confirming C reused the three saved artifacts. |
| Replay  | `[0,1,1,0]`            | Editing B recomputed B and C. C received A and the revised B. A and D retained their original producer.                                         |

Repeating each continuation request returned the same run. Reused steps added zero tokens and emitted no usage events. The old and revised reports retained their respective merged codes.

The adapter reported **1,120 input + 146 output = 1,266 tokens**. The test saved counts separately before process exit so it could observe C's 200 tokens even though the host lost that result. The six committed calls matched their usage events and checkpoint charges for **1,066 tokens**. The interrupted call kept its **1,187-token reservation** with no fabricated usage. The task therefore consumed **2,253 of 20,000 budget tokens**. These are observations from one pass. The test checks the accounting relationships on each run. Provider invoices were outside this check.

## Release limits

Fault injection ran in Go. The daemon and packaged window covered representative paths from the original qualification. Replay across daemon reconnects and in a packaged window remains unverified. The entire fault matrix has yet to run independently on every transport. Cold filesystem performance, sustained provider load, Linux and signed distribution outside this machine remain unverified. The mock account service checked the desktop boundary only. Keep resume and replay manual and scoped to interactive text plans. See the [operational switches](../runtime.md#durable-plan-attempts) and [rollback notes](../plans/task-execution.md#rollout-and-rollback).
