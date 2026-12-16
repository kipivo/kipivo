# 0017 — Browse external histories and retrieve authorized local knowledge

**Proposed · 2026-12-16 · P2.** Extends [local storage](0002-local-store.md), [account isolation](0007-account-workspaces.md) and [artifact references](0015-artifact-publication.md).

## Context

A user remembers a decision but cannot recall which conversation, note or coding tool contains it. Kipivo already has [SQLite FTS5 message search](../../internal/storage/sqlite/workspace.go) and [local search tests](../../internal/storage/sqlite/store_test.go). A person finding a result and a Bot sending that result to a provider are different operations.

## Proposed decision

### Read-only history and continuation

Start with user-selected exports or directories for Codex, Claude Code, Pi and Markdown. Add other formats through bounded, versioned importers after compatibility tests. Show source, project, date, freshness and parsing errors. Keep originals read-only. Never scan application profiles on sign-in or read credential stores. Exclude Canary data.

A user can browse, search, preview a handoff, edit the next instruction and retry a local scan without a model call. Continuing creates a new Kipivo conversation after reviewing the selected excerpts, Bot and destination. Preserve source references without impersonating an old run or importing grants, commands, pending tool calls or checkpoint authority. Any optional AI summary is a separately reviewed, billable request.

### Hybrid retrieval

1. **Register sources.** Keep account, source ID, type, version, scope and authorization generation with each derived record. Treat Bot memories, native message branches, published artifacts and explicitly mounted directories as distinct sources. A conversation attachment stays scoped to that conversation unless the user approves a separate import.
2. **Index locally.** Extend the existing FTS5 path with bounded text chunks and source locations. Start with Markdown and plain text. Qualify code and PDF extraction separately. Resolve paths in Go, enforce root and exclusion rules, reject escaping links and cap file sizes and extraction work. Never execute imported content.
3. **Rank within scope.** Apply access filters to lexical and vector candidates before returning snippets, counts or rankings. Optionally combine lexical rank with locally computed embeddings in the account SQLite store. Record the embedding model and version. A missing model or a rebuild leaves lexical search available. No external vector service or network fallback is required.
4. **Disclose deliberately.** Revalidate the source version, branch, recipient, purpose and destination when opening a result and again before dispatch. Present a bounded, editable excerpt with attribution and a context budget. Search visibility never authorizes cross-Bot memory access. Treat retrieved text as untrusted data under the [context rules](../context.md).
5. **Invalidate.** On deletion, replacement, unmount, revocation or account switch, immediately exclude affected results and cancel stale work. Remove obsolete chunks, vectors and previews. Reject late index writes from the old generation. Rebuilding the index cannot restore revoked access.

Local processing works offline in an already verified workspace. The [cold-start session gate](0006-workspace-access.md) remains in effect. The index is derived data, excluded from cloud sync and removable independently of originals.

## Alternatives and consequences

A hosted index introduces another disclosure boundary. Copying whole external sessions into native history would obscure provenance and retention. Keeping local source references and a rebuildable index adds disk and invalidation costs. Ship lexical search first and measure whether semantic ranking improves retrieval before enabling it by default.

## Verification and revisit

Use synthetic histories with overlapping text in two accounts, two Bots and sibling branches. Test multilingual search, malformed exports, duplicate scans, an escaping link, source replacement during preview and unmount during indexing. Confirm no stale hits, unchanged originals and zero provider requests during local operations. Compare recall, latency and disk use with FTS5 alone. Revisit before background access outside a mounted workspace, remote embeddings or automatic inclusion in prompts.
