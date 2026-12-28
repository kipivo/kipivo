# ADR-0008 · Project index, search and code context

## Status & Context

Implemented. This extends the reader introduced in [ADR-0007](./0007-native-loop-and-client.md). The file panel, terminal and two built-in model engines need the same project boundaries and source coordinates. The bounded repository map cannot find declarations past its first 60 files. Separate directory walks and a ripgrep JSON stream also made it expensive to identify a single matching line with thousands of occurrences.

## Decision

- **Go owns the request.** The [Host](../../internal/host/analysis.go) chooses a project and search scope, validates a closed set of operations, and supplies question hints only to `project_context`. This decision introduced protocol 3. [ADR-0010](./0010-batched-code-lookups.md) introduced protocol 4. [ADR-0011](./0011-batched-project-reads.md) advances the local channel and helper capabilities to protocol 5. Restart an older `kipivo serve` after updating the client and helpers together. Route bounded requests over framed stdio, keeping query text out of process arguments.
- **Rust owns read-only analysis.** The [catalog](../../crates/analysis/src/catalog.rs) walks at most 25,000 entries to depth 64, excluding hidden, sensitive, generated and linked paths. A source scan reads at most 96 MiB. The [search engine](../../crates/analysis/src/search.rs) uses ripgrep's matcher libraries. The desktop file panel can explicitly include visible ignored documents. Agent queries, code commands and the symbol index always use project ignore rules. The standalone `rg` executable remains available to the external Pi CLI.
- **Cache facts per reader.** Reconcile the catalog once per reader request, reusing a Tree-sitter parser per language. On Unix, use file identity, size, mtime and ctime to skip unchanged files. On Windows, recheck the digest. Parse new or changed content only. Retain paths, stamps, digests, declaration positions and syntax facts in memory. Drop removed and excluded entries. Cap facts at 8,192 per source file and total index cost at 250,000 units including outline symbols and file entries. A focused lookup can evict other entries. Switching roots, cancellation, reader retirement or 60 seconds of inactivity releases the cache.
- **Return coordinates, then recheck.** Search and context results carry file-relative positions and versions. The initiating Go client reopens files below the selected root and checks identity, digest and range before constructing excerpts. The Pi search adapter also verifies the version before reading matching lines. Directory navigation, permission checks, writes and approvals stay with Go.
- **Select context on demand.** The [selector](../../crates/analysis/src/context.rs) ranks the current file, question and symbol matches, paths, direct import or call neighbors and Git changes. Use at most eight fragments of at most 18 lines each. Go verifies the final UTF-8 size including headings. The default is 6,144 bytes, configurable from 512 to 12,288. The model can request a local query. It cannot set a broader file scope or supply the client's implicit hints.

## Explicit Non-Goals

No on-disk project database, background watcher or remote embedding service. A closed reader leaves no index to migrate or synchronize. Calls and references describe syntax. Without a language server they cannot prove which overload, imported alias or dynamic target runs. The protocol grants no additional edit or execution capability.

## Consequences & Verification

A cold query pays the cost of discovery and parsing. Later queries still reconcile file metadata. Incomplete results are marked as limited, and ordinary listings can be paged. Context fragments are observations of a particular file version. They can be sent to the configured model when it calls the tool, so a caller must verify the target again before editing.

[Rust tests](../../crates/analysis/src/index/tests.rs) cover invalidation, ignored files, syntax roles, cache pressure and ranking. [Go tests](../../internal/host/code_query_test.go) and Pi tests exercise the same [tool records](../../tests/fixtures/code-tools.json). The legacy Go terminal tests (`apps/cli/interactive_test.go`, removed under [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md)) queried with no model, and the [packaged test](../../internal/host/packaged_test.go) verifies the shipped worker and helper together.
