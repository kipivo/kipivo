# Architecture decision records

An **adopted** record describes a boundary in the current code. A **proposed** record guides upcoming work and can change before implementation. Mark a replaced record **superseded** and link its successor so previous rationale remains available.

| ID                                | Decision                                                             | Status   |
| --------------------------------- | -------------------------------------------------------------------- | -------- |
| [0001](0001-local-first.md)       | Ship an independent desktop shell and Bun account service            | Adopted  |
| [0002](0002-local-store.md)       | Use a single Go-owned SQLite store for desktop history               | Proposed |
| [0003](0003-run-ownership.md)     | Separate durable runs from view subscriptions and isolate the engine | Proposed |
| [0004](0004-message-branches.md)  | Preserve answer versions with parent links and an active path        | Proposed |
| [0005](0005-provider-contract.md) | Normalize capabilities and streaming at the provider boundary        | Proposed |

Add a record when changing who owns data, where code runs, or which boundary controls access. Include the motivating user need, viable alternatives, consequences and a concrete reason to revisit. Keep implementation details in the [engineering guides](../README.md).
