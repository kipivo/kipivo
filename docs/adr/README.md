# Architecture decision records

An **adopted** record describes a boundary in the current code. A **proposed** record guides upcoming work and can change before implementation. Mark a replaced record **superseded** and link its successor so previous rationale remains available.

| ID                                                  | Decision                                                             | Status   |
| --------------------------------------------------- | -------------------------------------------------------------------- | -------- |
| [0001](0001-local-first.md)                         | Ship an independent desktop shell and Bun account service            | Adopted  |
| [0002](0002-local-store.md)                         | Use a single Go-owned SQLite store for desktop history               | Adopted  |
| [0003](0003-run-ownership.md)                       | Separate durable runs from view subscriptions and isolate the engine | Adopted  |
| [0004](0004-message-branches.md)                    | Preserve answer versions with parent links and an active path        | Adopted  |
| [0005](0005-provider-contract.md)                   | Normalize capabilities and streaming at the provider boundary        | Adopted  |
| [0006](0006-workspace-access.md)                    | Require a verified login before entering the workspace               | Adopted  |
| [0007](0007-account-workspaces.md)                  | Scope local storage and background jobs to the verified account      | Adopted  |
| [0008](0008-pi-and-daemon.md)                       | Run Pi in a Bun worker and support an optional desktop daemon        | Adopted  |
| [0009](0009-parallel-runs.md)                       | Bound parallel model, plan and tool execution                        | Adopted  |
| [0010](0010-durable-plan-tasks.md)                  | Resume a plan from committed step results                            | Adopted  |
| [0011](0011-plan-replay.md)                         | Replay affected steps after a plan edit                              | Adopted  |
| [0012](0012-workspace-task-center.md)               | Find tasks, explore run traces and compare attempts                  | Adopted  |
| [0013](0013-usage-and-budgets.md)                   | Separate reported usage, budget charges and estimated cost           | Proposed |
| [0014](0014-evaluation-and-regression.md)           | Evaluate recorded runs against explicit baselines                    | Proposed |
| [0015](0015-artifact-publication.md)                | Publish versioned artifacts and authorize each reuse                 | Proposed |
| [0016](0016-agent-teams.md)                         | Review team plans and record handoffs between Bots                   | Proposed |
| [0017](0017-local-knowledge.md)                     | Browse external histories and retrieve authorized local knowledge    | Proposed |
| [0018](0018-daemon-first.md)                        | Make the local daemon the single execution owner                     | Proposed |
| [0019](0019-remote-clients.md)                      | Pair remote clients with explicit, revocable capabilities            | Proposed |
| [0020](0020-encrypted-sync.md)                      | Opt in to client-encrypted synchronization across devices            | Proposed |
| [0021](0021-command-admission.md)                   | Admit one run per user intent across local clients                   | Adopted  |
| [0022](0022-event-delivery.md)                      | Deliver committed updates to independent readers                     | Adopted  |
| [0023](0023-workspace-recovery.md)                  | Verify local backups before replacing a workspace                    | Proposed |
| [0024](0024-resource-governance.md)                 | Persist workspace limits and bound queued model calls                | Proposed |
| [0025](0025-scheduling-in-chat.md)                  | Review one-time and recurring schedules in chat                      | Adopted  |
| [0026](0026-profile-runtime.md)                     | Share one profile runtime across embedded and daemon modes           | Adopted  |
| [0027](0027-desktop-spa-router.md)                  | Build the desktop frontend as a plain TanStack Router SPA            | Proposed |
| [0028](0028-runtime-boundaries-and-capabilities.md) | Separate trusted, agent, live and plugin runtimes                    | Proposed |

The [P0 decisions](0012-workspace-task-center.md#delivery-order) include [plan lineage and explicit restore](0011-plan-replay.md#plan-lineage-and-explicit-restore). See [local P0 verification](../verification/task-execution.md#p0-verification) for coverage and limits. [Native provider adapters](0005-provider-contract.md#native-provider-adapters) remain a proposed extension to ADR 0005.

Start with [the P0–P3 delivery order](0012-workspace-task-center.md#delivery-order) for runtime and workspace proposals. The [deferred scope](0012-workspace-task-center.md#deferred-scope) lists ideas that do not block task recovery.

The [0.1.0 archive](../archive/0.1.0.md) lists the original decisions through 0005. Adoption describes the architectural boundary. Each user journey still needs its own acceptance evidence.

Add a record when changing who owns data, where code runs, or which boundary controls access. Include the motivating user need, viable alternatives, consequences and a concrete reason to revisit. Keep implementation details in the [engineering guides](../README.md).
