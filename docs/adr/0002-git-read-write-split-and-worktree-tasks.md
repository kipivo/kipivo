# ADR-0002: Read-only Rust Git boundary, Go-owned worktree mutations, and Host RPC preconditions

- **Status**: Implemented. [ADR-0006](./0006-shared-local-core.md) specifies the optional local transport.
- **Date**: 2026-12-26
- **Owners**: Rust Helper (`crates/core` and `crates/git`), Desktop Host (`internal/host`)

## Context

Desktop coding workbenches benefit strongly from two capabilities pioneered by worktree-native tools:

1. **Immediate repository orientation**: Showing current branch, detached/unborn `HEAD`, linked-worktree status, and ahead/behind counts without spawning ambient system `git` processes during read-only inspection.
2. **Isolated background task checkouts (`git worktree`)**: Allowing background or parallel tasks to propose or test changes without colliding with the user's active working tree.

At the same time, Kipivo enforces strict desktop invariants ([ARCHITECTURE.md](../../ARCHITECTURE.md#key-invariants)):

- `internal/host` compiles with `CGO_ENABLED=0` and owns all native permissions, consent dialogs, process lifetimes, working-copy writes, and patch approvals.
- `crates/core` (`kipivo-core`) is a standalone Rust subprocess using vendored `libgit2` with networking disabled; it never mutates `.git/index`, never spawns `git`, and never owns user approvals.
- The native desktop and the standalone Go terminal client both use the local Go host. Linux exposes only the terminal.

## Decision

### 1. Read-only Git repository metadata stays in `kipivo-core` (Implemented)

- Extend [`crates/git/src/lib.rs`](../../crates/git/src/lib.rs) with `kipivo-core git-summary --root <dir>`.
- Expose `kipivo-core git-log --root <dir>` for a bounded list of local commit subjects, authors and timestamps. It never fetches, resolves arbitrary revisions from the WebView or writes repository state.
- Expose `kipivo-core git-commit --root <dir> <short-id>` for the selected commit's bounded file list. The ID must come from the bounded `git-log` result, is resolved only within that same history window, and returns paths and statuses without file contents.
- Using vendored `libgit2` with System/XDG/Global configuration disabled, emit a bounded six-field NUL-terminated summary (`state`, `worktree`, `branch`, `head`, `ahead`, `behind`) covering normal branches, `detached` HEAD, `unborn` repositories, linked worktrees (`Repository::is_worktree`), and offline ahead/behind counts against local upstream tracking refs.
- Validate all fields in [`internal/host/changes.go`](../../internal/host/changes.go) (`parseGitSummary`), scope reads to the active workspace revision and directory identity (`readProject`), attach `Summary` to `Host.Changes`, and expose `Desktop.GitSummary` on [`apps/desktop/main.go`](../../apps/desktop/main.go).

### 2. Worktree lifecycle mutations belong exclusively to Go `internal/host` (Implemented)

- **Authority split**. The Go host owns all worktree mutations and native prompts. It resolves the system Git executable and uses bounded `command()` calls only for worktree creation, relocation and non-forced removal of the absent staging path. Rust provides read-only metadata and checks via `git-task`. Ordinary Git views and read-only tasks remain independent of the Git executable.
- **Approval and isolation**. The user opts in to a separate editable copy. The native prompt identifies the provider, source project, destination, generated branch and starting commit. Go rechecks the workspace revision and owner before accepting the request. The service validates the approved provider before allocating a checkout and uses the full approved commit ID even if HEAD moves while queued. A background worker uses no fallback providers. A retired connection requires an explicit replacement and fresh approval. Only the new checkout gets text-edit permission. The agent receives no shell, browser or account token.
- **Non-blocking lifecycle**. A worker claims a queued task as `provisioning`, reserves a private sibling directory under `../.kipivo-worktrees/<project>/<task-id>` and persists its path and filesystem identity before Git starts. Git and inference run outside the queue transaction. The task enters `running` only after verifying the checkout, then `review` on success and `done` after removal. A pause, cancellation, failure or crash retains any attached checkout for inspection. Recovery never replays inference. A retry gets fresh approval and a new branch.
- **Sensitive paths**. Git materializes tracked content from the approved commit. The host never copies unstaged content, extra ignored files or shared directories. Any future `.worktreeinclude` support must reject sensitive paths using [the shared fixtures](../../tests/fixtures/sensitive-paths.json). Agent tools and previews retain their usual restrictions. Task review can also display ignored files created by that task if their contents match the last recorded digest.
- **Review and cleanup**. Task views use the saved source and checkout identities and a separately authorized file list. The file manager can reveal the directory without passing its path through the WebView. Each read verifies the checkout branch and commit before and after reading. Cleanup requires new native consent. It checks hidden, ignored and untracked files before and after a Git move to a private sibling. If files changed, the host restores the folder. A clean folder moves to the OS trash before Git unregisters it. An already missing folder can be unlinked without touching the original repository. No automatic merge, commit, push, branch deletion, forced removal or global pruning is performed. Both individual and bulk task deletion preserve attached checkouts.

### 3. Local consumers and the Host RPC boundary

- The desktop and `apps/cli` call the same Go host in their respective processes. The terminal supplies interactive confirmation callbacks, keeps prompts in memory and never loads WebView, account or PTY state. CLI flags and TUI commands share operations. They cannot change Host policy.
- Multiple local clients coordinate scheduled jobs through the transactional store and single worker lock. The detached worker opens no listener. The terminal can unlink a missing task checkout after confirmation. Removal of a live checkout stays with Git or the desktop's recoverable cleanup flow.
- Reading the queue or previewing a template in a terminal leaves a dormant worker stopped. Execution and retry require explicit intent. A retry shows the saved goal, source task and proposed time. Shared model changes invalidate the affected live connection before it can send more conversation content.
- A foreground supervisor can own a live built-in session for a native client. Only the [local protocol](./0006-shared-local-core.md) crosses processes. Keep the full `Desktop` facade private and do not expose it to Relay.

## Explicit Non-Goals

- **No CGo bindings** between Go and `libgit2` / Rust (`CGO_ENABLED=0` remains mandatory).
- **No network fetch/push/pull inside `kipivo-core`**: `libgit2` remains compiled without SSH/HTTPS transport.
- **No standalone persistent PTY daemon (`orcad`-style)** unless cross-restart terminal survival becomes an explicit product requirement; current workbench terminals remain tied to the Go host lifetime for predictable process cleanup on macOS and Windows ConPTY.

## Consequences & Verification

- **Positive**: Users can review isolated edits while retaining local work in their original project. The originating Go client retains approval and review authority.
- **Verification**:
  - [Rust Git unit tests](../../crates/git/src/lib.rs) and [binary integration tests](../../crates/core/tests/git.rs) (`cargo test --workspace --locked`).
  - Go parser, revision-isolation, unborn/ahead-behind/worktree tests in [`internal/host/changes_test.go`](../../internal/host/changes_test.go), worktree creation, clean-only removal and task binding tests in [`internal/host/worktree_test.go`](../../internal/host/worktree_test.go), plus boundary checks in [`apps/desktop/window_boundary_test.go`](../../apps/desktop/window_boundary_test.go).
