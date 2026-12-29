# Architecture Decision Records (ADRs)

This directory records significant architectural and product-boundary decisions for Kipivo.

While [ARCHITECTURE.md](../../ARCHITECTURE.md) describes the **current** system topology and module ownership, and [`docs/design/`](../design/run-identity.md) traces concrete protocol mechanics, ADRs capture **why** we chose one boundary over alternatives—and which tempting patterns are explicitly out of scope.

## Lifecycle and status

Each ADR uses a four-digit monotonic number (`NNNN-short-slug.md`) and declares one of the following statuses:

- **Proposed** — Under review before implementation begins.
- **Accepted** — Approved direction and binding constraint for upcoming implementation work.
- **Implemented** — Landed in code, covered by automated tests, and enforced by checks where applicable.
- **Partially Implemented** — Foundational primitives have landed; remaining phases are Accepted and constrained by the record.
- **Superseded by ADR-XXXX** — Replaced by a newer decision; kept for historical context.

When a change alters an invariant covered by an existing ADR, update or supersede that ADR in the same pull request alongside callers, tests, and [ARCHITECTURE.md](../../ARCHITECTURE.md).

## Index

Records describe the components present when a decision was made. See [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md) for the current provider loop, transport, CLI and release layout. The project reader decisions still apply to the Rust analysis library and Go desktop host.

| ADR                                                                       | Title                                                                                | Status                 | Scope                                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------- | ---------------------------------------------------------- |
| [ADR-0001](./0001-in-process-agent-resilience-and-secret-masking.md)      | In-process agent resilience, outbound secret masking, and batch read-only tools      | Superseded by ADR-0012 | `crates/agent`, `internal/agent`                           |
| [ADR-0002](./0002-git-read-write-split-and-worktree-tasks.md)             | Read-only Rust Git boundary, Go-owned worktree mutations, and Host RPC preconditions | Implemented            | `crates/git`, `internal/host`, `apps/desktop`              |
| [ADR-0003](./0003-progressive-disclosure-and-intent-driven-ux.md)         | Progressive disclosure and intent-driven UX over unchanged security boundaries       | Partially Implemented  | `apps/desktop/src`, `internal/host`                        |
| [ADR-0004](./0004-host-owned-automatic-writes-and-web-search-boundary.md) | Host-owned automatic writes and an explicit web-search boundary                      | Implemented            | `internal/host`, `apps/desktop`                            |
| [ADR-0005](./0005-database-backed-provider-credentials-and-web-search.md) | Database-backed provider credentials and host-controlled web search                  | Implemented            | `apps/api`, `packages/db`, `internal/host`                 |
| [ADR-0006](./0006-shared-local-core.md)                                   | Optional local core, per-client agent sessions and Rust operations                   | Superseded by ADR-0012 | `internal/corews`, `crates/core`                           |
| [ADR-0007](./0007-native-loop-and-client.md)                              | Native Go engine, independent client, durable receipts and on-demand Rust reader     | Superseded by ADR-0012 | `internal/desktop`, `internal/host`, `crates/agent`        |
| [ADR-0008](./0008-project-index.md)                                       | Project index, search and code context                                               | Implemented            | `crates/analysis`, `internal/host`                         |
| [ADR-0009](./0009-rust-workspace.md)                                      | Single native helper, read-only libraries and sandbox feature                        | Implemented            | `crates/`, `scripts/architecture-checks`                   |
| [ADR-0010](./0010-batched-code-lookups.md)                                | Ordered code lookups with a single index refresh                                     | Implemented            | `crates/analysis`, `internal/host`                         |
| [ADR-0011](./0011-batched-project-reads.md)                               | Grouped text searches, directory metadata, Git baselines and worktree review         | Implemented            | `crates/`, `internal/host`                                 |
| [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md)                 | Rust CLI core (`kipivo serve`) and MyGo desktop broker over local WebSocket          | Partially Implemented  | `crates/`, `apps/desktop`, `internal/`, `scripts/terminal` |
| [ADR-0013](./0013-desktop-identity.md)                                    | Desktop identity selection and on-device transfers                                   | Implemented            | `apps/desktop`, `internal/host`                            |

## Required sections for new ADRs

1. **Status & Context** — Concrete problem, constraints, and external references evaluated.
2. **Decision** — Clear architectural rules and ownership boundaries.
3. **Explicit Non-Goals** — Alternatives considered and rejected, with reasons.
4. **Consequences & Verification** — Trade-offs and automated checks that keep the decision from drifting.
