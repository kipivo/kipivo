# ADR-0009 · One native helper with four Cargo packages

## Status & Context

Implemented. [ADR-0008](./0008-project-index.md) added search and project context to the Rust reader. Ranking needed the current changed paths and decoded the NUL-separated output of `git-status`. This coupled code analysis to both the Git implementation and its external wire format. A single package also made read-only libraries depend on the same build settings as the sandbox executor.

The four packages below describe the original reader split. [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md) adds the Rust agent and CLI and describes the current six-crate workspace.

## Decision

The [Cargo workspace](../../Cargo.toml) owns the version, Rust edition, minimum toolchain, dependency versions and release settings. It builds one executable and three private libraries.

| Package                                             | Owns                                                                               | Direct production dependencies within the workspace |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| [kipivo-core](../../crates/core/src/main.rs)        | CLI dispatch, standard streams, capability reporting and the framed reader         | All three libraries                                 |
| [kipivo-git](../../crates/git/src/lib.rs)           | Read-only libgit2 access, filtered status pages, HEAD data and worktree checks     | `kipivo-security`                                   |
| [kipivo-analysis](../../crates/analysis/src/lib.rs) | File discovery, search, Tree-sitter, the per-root symbol index and context ranking | `kipivo-security`                                   |
| [kipivo-security](../../crates/security/src/lib.rs) | Shared path exclusions and the optional macOS Seatbelt executor                    | None                                                |

The [reader](../../crates/core/src/reader.rs) supplies a callback for changed paths. Only a validated `project_context` request evaluates it. The Git library returns the paths from the same filtered first page as `git-status`. A folder without a usable repository gets an empty set. The analysis library ranks only entries already admitted by its own catalog. Hints never authorize a file read.

Only `kipivo-core` requests the `sandbox` feature. Its explicit `exec` command applies grants already approved in Go. The [read protocol](../../crates/core/src/protocol.rs) cannot dispatch `exec`, `git-task` or `git-inspect`. Go retains responsibility for permissions, process lifetime, file writes and Git mutations.

## Explicit Non-Goals

This split adds no new process, network listener, CGo binding, dynamic library or on-disk cache. It preserved `kipivo-core/3`, the executable name and release layout. [ADR-0010](./0010-batched-code-lookups.md) subsequently introduced protocol 4 for batched lookups. Cargo features control compilation. The Go host and the reader's operation list enforce runtime permissions.

## Consequences & Verification

Cargo unifies features across a workspace build. The [Rust checks](../../scripts/workspace/rust.ts) compile the Git and analysis targets together without the binary first, so they cannot require the executor. [Architecture checks](../../scripts/architecture-checks/rust.ts) also check tests, build dependencies, target-specific declarations and package ownership.

Run `bun run cli check arch` and `bun run cli check rust`. The [reader integration tests](../../crates/core/tests/git.rs) use a real repository to check that committing a file removes its ranking hint on the next request. Verify the packaged executable with `bun run cli desktop verify-bundle` and the terminal archive with `bun run build:cli`.
