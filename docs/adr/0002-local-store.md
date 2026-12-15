# 0002 — Local history under one Go writer

**Adopted.** See the [SQLite store](../../apps/desktop/internal/storage/sqlite/store.go). See the [storage model](../storage.md).

## Context

A user needs to reopen conversations offline and recover a partial answer after a crash. Several windows may show the same work. The API database holds identity and theme preferences.

## Decision

Store local conversations, run checkpoints and decisions in a Next-specific SQLite database behind Go repositories. Use the system credential store for provider keys. Keep materialized history and a bounded stream of committed updates for reconnection. Preserve order with explicit positions and per-run sequences.

## Alternatives and consequences

WebView storage is convenient for themes and drafts, but a background task would depend on page state. Putting conversation history directly in PostgreSQL makes offline use depend on a second local copy. Rebuilding the entire view from a permanent event log makes retention and upgrades more complex.

A single local writer keeps transactions and crash recovery together. The application inherits responsibility for schema upgrades, consistent backups, disk errors, key removal and data deletion.

**Driver selection (Phase 1.1).** Selected `modernc.org/sqlite` (pure Go, CGO-free) over `mattn/go-sqlite3` (CGO) and `ncruces/go-sqlite3` (WASM) to keep cross-platform Go/MyGo builds and CI free of C toolchains while providing built-in FTS5 (Phase 3), standard `database/sql` transactional migrations (`PRAGMA user_version`), WAL mode, and enforced foreign keys. Provider secrets remain in the OS credential store rather than SQLite; at-rest encryption relies on OS volume encryption (FileVault/BitLocker) unless a future release requires application-level encryption.

## Revisit when

A separately supervised worker needs write access or multi-device edits become a primary workflow. Define a single writer or a versioned replication protocol before adding another process that can change history.
