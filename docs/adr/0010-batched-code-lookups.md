# ADR-0010 · Batch independent code lookups in the Rust reader

## Status & Context

Implemented. [ADR-0008](./0008-project-index.md) introduced a per-project syntax index and [ADR-0009](./0009-rust-workspace.md) separated analysis from the executable. A sequence of related questions such as “where is this defined and who calls it?” used to repeat directory traversal and file metadata checks for each question, even with a warm index. Historical transport benchmarks identified repeated reconciliation as a substantial cost.

## Decision

Keep the existing process boundary. The [reader](../../crates/core/src/reader.rs) introduced `kipivo-core/4` with the `batch-lookup` capability. The local channel adopted version 4 at the same time. [ADR-0011](./0011-batched-project-reads.md) advances both to version 5 and retains this lookup contract. Upgrade the CLI, desktop and helpers together and restart any older `kipivo serve`. Clients reject incompatible running services.

The [framing protocol](../../crates/core/src/protocol.rs) uses a four-byte big-endian payload length. Send `batch_lookup`, one NUL byte and a UTF-8 JSON object in one `read-stdio` request. For example, the JSON part of a request can be

```json
{
  "queries": [
    { "op": "find_definition", "query": "invoiceTotal" },
    { "op": "find_callers", "query": "invoiceTotal", "offset": 50 }
  ]
}
```

- The entire payload including the operation and NUL must fit in 16 KiB. Accept 1–16 project-wide lookups. Each item has one of `find_symbol`, `find_definition`, `find_references`, `find_callers` or `find_imports`, a nonblank query of at most 512 UTF-8 bytes and an optional zero-based integer offset from 0 to 24,999. The default is zero.
- [Go](../../internal/host/code_batch.go) validates the complete request and selects the authorized project. The [Rust analysis library](../../crates/analysis/src/search/batch.rs) independently validates every item before refreshing that project's catalog once. Unknown fields and invalid items fail the entire batch. Each lookup uses the same reconciled facts, ranking and ignore rules as a single lookup.
- A successful reply is an ordered JSON array of at most 512 KiB. Each entry holds its one-based `position` and a `page` with `hits`, `limited` and `more`. Preserve empty pages and repeated queries. Give each page `floor(100 / count)` hits at most. File hits carry relative paths, syntax metadata, positions and digests. They carry no source text. A failed operation uses the existing failure sentinel.
- Go validates all positions, page shapes and bounds before opening source files. It then [reopens the project files and checks their digests](../../internal/host/code_query.go) under the same policy as single lookups. Each query receives `floor(65536 / count)` bytes of rendered locations. Headings, pagination hints and JSON metadata are separate. Stale entries are omitted and mark their page `limited`. The client computes `next` per item from consumed positions, including when a byte limit stops a page early.

For two empty result sets, the reader returns

```json
[
  { "position": 1, "page": { "hits": [], "limited": false, "more": false } },
  { "position": 2, "page": { "hits": [], "limited": false, "more": false } }
]
```

## Explicit Non-Goals

The batch cannot select another root, supply a file path, override ignore rules, request context ranking, search arbitrary text, call Git, invoke tools recursively or change permissions. Use the dedicated operations for these requests. There is no production dynamic-library loader, FFI memory contract, background indexer or persistent cache. The opt-in `purego` comparison stays in test builds.

## Consequences & Verification

The [CLI and TUI](../cli.md#explore-project-code), Pi and the Go agent can ask independent questions together without more processes or permission prompts. The index is consistent across a batch, but a filesystem scan is not an atomic snapshot. A later page reconciles the project again. Fewer operations per batch provide more room per result.

[Rust tests](../../crates/analysis/src/index/tests.rs) count catalog refreshes and check pagination. [Go tests](../../internal/host/code_batch_test.go) exercise both local and shared readers, invalid requests, stale files and malformed replies. The legacy Go terminal tests (`apps/cli/interactive_test.go`, removed under [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md)) and the [packaged service](../../internal/host/packaged_test.go) cover real consumers.
