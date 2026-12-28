# ADR-0011 · Group project reads by checkout and permission scope

## Status & Context

Implemented. [ADR-0010](./0010-batched-code-lookups.md) grouped syntax lookups. Searching several patterns still traversed the same files once per pattern. Comparing several files opened the same checkout repeatedly. Task review assembled results from separate repository reads. The file panel also maintained its own directory traversal in Go.

## Decision

Keep [four Rust crates](./0009-rust-workspace.md) and one executable. The executable dispatches operations. Analysis owns file discovery, search and syntax. Git owns repository reads. Security provides the common path rules and the optional sandbox. Neither analysis nor Git depends on the other. The Go client chooses the root, validates each reply and owns permissions, current file reads for display, approvals and writes.

Upgrade the [helper](../../crates/core/src/main.rs) and local service together to protocol 5. Restart older `kipivo serve` processes. The existing framing, project binding and `batch_lookup` format remain in use.

### Project reader

Only closed, read-only operations are available on [the shared reader](../../crates/core/src/reader.rs).

- [`search_many`](../../crates/analysis/src/search/batch.rs) accepts `{"queries":[{"pattern":"invoice"},{"pattern":"^total","regex":true,"ignoreCase":true}]}`. A request has 1–5 single-line patterns. Flags default to false. Validate the whole request and compile all patterns before traversal. Always apply the agent ignore policy. Share one directory scan, a 96 MiB source budget and one digest per matching file. Match LF and CRLF logical lines, retain a lone carriage return as content and compute the digest from the original bytes. The ordered reply uses the same position and page envelope as `batch_lookup`. Return at most 25 hits per pattern. The 16 KiB request and 512 KiB batch reply bounds apply.
- [Go](../../internal/host/search_batch.go) checks every group before opening candidate files. Group verification by file, then spend the 80-hit tool budget in request order. Preserve duplicate queries, empty groups and truncation flags. The Go engine renders verified excerpts. Pi receives coordinates and hashes and rechecks the files locally. A failed recheck marks the affected group incomplete. Only an empty, fully verified group reports no matches. Both engines expose `batch_search`.
- [`list_directory` and `recent_files`](../../crates/analysis/src/catalog/browse.rs) return metadata only. One lists immediate children including empty directories. The other walks breadth first and ranks files by modification time. Both include ordinary ignored files, skip private paths and links, examine at most 25,000 entries and return pages of at most 100. [Go](../../internal/host/project_listing.go) pins each parent, checks each candidate and confirms the parent still belongs to the project. Advance by the raw candidate count even when stale entries are omitted. Every continuation includes the raw offset and a cursor over the consumed sort keys. On a changed prefix Rust returns a fresh first page with `reset`. The [client](../../apps/desktop/src/features/workbench/file-page.ts) discards stale rows and loads at most four more pages to restore the previous position. A second reset leaves a fresh page for manual continuation.

### Client-only Git reads

- [`git-inspect-batch`](../../crates/git/src/inspection.rs) accepts 1–12 distinct, NUL-terminated paths on stdin for one authorized checkout. Inspect literal paths against the same status, index and HEAD tree. Recheck HEAD before returning. Each reply record contains the exact input path, source kind and bounded UTF-8 baseline, each terminated by NUL. [Go](../../internal/host/git_batch.go) rejects partial, reordered or extra records before reading the working files. Keep the singleton command for one path. Group duplicate references only within their originating checkout and restore the requested order.
- [`git-task --review`](../../crates/git/src/task.rs) checks the linked checkout and accepts up to 128 recorded output names on stdin. A four-byte big-endian count precedes a `git-view` reply. Validate all supplied names first. Read ordinary status once, then check only the missing names for ignored status. Only the ignored subset of those names can occupy its first rows. The entire page stays within 300 entries. With no receipts, use `git-view` directly. [Go](../../internal/host/worktree_outputs.go) verifies the branch, the ordered subset and the original receipt digest before displaying ignored file contents. Cleanup still requires an independent clean-checkout proof.

## Explicit Non-Goals

No new crate, long-lived cache, dynamic library, remote file-content endpoint or shared write capability. A batch is a bounded optimization. It does not create an atomic filesystem snapshot or grant access to another checkout.

## Consequences & Verification

The extra client metadata checks cost time for small folders. Grouping siblings avoids reopening their parent for every row. No directory handle or source content is cached across requests.

[Analysis tests](../../crates/analysis/src/index/tests.rs) count scans and reads. [Git tests](../../crates/core/tests/git.rs) check complete replies and checkout isolation. [Go tests](../../internal/host/search_batch_test.go) cover both engines, direct and shared readers, stale sources and invalid frames. [Browser tests](../../internal/host/project_files_test.go) check pagination and link filtering. Agent tests verify order, cancellation and result budgets. The [packaged service test](../../internal/host/packaged_test.go) exercises the released helper and worker together.
