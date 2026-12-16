# Architecture decision records

An **adopted** record describes a boundary in the current code. A **proposed** record guides upcoming work and can change before implementation. Mark a replaced record **superseded** and link its successor so previous rationale remains available.

| ID                                    | Decision                                                             | Status   |
| ------------------------------------- | -------------------------------------------------------------------- | -------- |
| [0001](0001-local-first.md)           | Ship an independent desktop shell and Bun account service            | Adopted  |
| [0002](0002-local-store.md)           | Use a single Go-owned SQLite store for desktop history               | Adopted  |
| [0003](0003-run-ownership.md)         | Separate durable runs from view subscriptions and isolate the engine | Adopted  |
| [0004](0004-message-branches.md)      | Preserve answer versions with parent links and an active path        | Adopted  |
| [0005](0005-provider-contract.md)     | Normalize capabilities and streaming at the provider boundary        | Adopted  |
| [0006](0006-workspace-access.md)      | Require a verified login before entering the workspace               | Adopted  |
| [0007](0007-account-workspaces.md)    | Scope local storage and background jobs to the verified account      | Adopted  |
| [0008](0008-pi-and-daemon.md)         | Run Pi in a Bun worker and support an optional desktop daemon        | Adopted  |
| [0009](0009-parallel-runs.md)         | Bound parallel model, plan and tool execution                        | Adopted  |
| [0010](0010-durable-plan-tasks.md)    | Resume a plan from committed step results                            | Adopted  |
| [0011](0011-plan-replay.md)           | Replay affected steps after a plan edit                              | Adopted  |
| [0012](0012-workspace-task-center.md) | Find and manage plan tasks across a workspace                        | Proposed |

The [0.1.0 archive](../archive/0.1.0.md) lists the original decisions through 0005. Adoption describes the architectural boundary. Each user journey still needs its own acceptance evidence.

Add a record when changing who owns data, where code runs, or which boundary controls access. Include the motivating user need, viable alternatives, consequences and a concrete reason to revisit. Keep implementation details in the [engineering guides](../README.md).
