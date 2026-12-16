# 0020 — Opt in to client-encrypted synchronization across devices

**Proposed · 2026-12-16 · P3.** Builds on [local-first storage](0002-local-store.md), [branch identity](0004-message-branches.md) and [profile isolation](0007-account-workspaces.md). Independent of [remote control](0019-remote-clients.md).

## Context

A user wants the same assistants and selected history on two computers without granting the account service access to the underlying content. The current [preference schema](../../packages/db/src/schema.ts) and [theme queue](../../internal/account/sync_queue.go) handle appearance. They establish neither device trust nor encryption for workspace records.

## Proposed decision

Keep local SQLite authoritative for each device. Propose an opt-in incremental protocol in which authorized clients encrypt and authenticate each version before upload. The existing API authenticates accounts and scopes opaque records, revisions and cursors in PostgreSQL. The service must never receive plaintext workspace payloads, provider credentials or content decryption keys.

| Stage    | Eligible content                                                                                                                                  | Conditions on receipt                                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1        | Explicitly selected Bot configuration, Skill snapshots, memories and plan definitions                                                             | Resolve references locally. Require review before enabling imported Skills, binding a provider or disclosing memories. Plans arrive as drafts.               |
| 2        | Selected encrypted conversation branches                                                                                                          | Preserve immutable message and parent identities. Keep concurrent children. Validate ancestry before making a branch available. Keep active selection local. |
| Excluded | Model keys, sessions, grants, approvals, schedules, live runs, execution receipts, task budgets, local paths, raw attachments and derived indexes | Never recreate dispatch authority or resume work from synchronized content. Review each future data class separately.                                        |

- **Consent and isolation.** Start with an empty selection. Preview the included records and dependencies. Scope device enrollment, pending changes and cursors to the verified service origin and account. Signing in alone uploads no history. Stop processing on lock or identity change.
- **Convergence.** Use stable opaque operation IDs, authenticated object versions, optimistic revisions and resumable downloads. Duplicate delivery is idempotent. Preserve concurrent edits to mutable records for explicit resolution. Hold incomplete dependencies until verified. Propagate deletions with tombstones and define stale-device resynchronization before pruning them.
- **Trust.** Require reviewed device enrollment, key rotation, recovery and lost-device removal. A credential reset must not silently grant the service decryption access. Document unrecoverable key loss, already downloaded copies and the limits of revocation. Identify visible metadata such as sizes, timing and device associations. A confidentiality goal alone cannot establish a zero-knowledge guarantee.

## Alternatives and consequences

Uploading a SQLite file mixes device-local authority with shareable content and makes concurrent edits hard to reconcile. Server-readable replication simplifies search and recovery but violates the content boundary. Client encryption requires local search, explicit recovery and protocol compatibility testing. The existing theme flow remains independent.

## Verification and revisit

Require a separate protocol specification, threat model and cryptographic review before implementation. Use two disposable devices to exercise offline edits, concurrent branches, duplicate and out-of-order delivery, tampering, interrupted rotation, account changes, stale deletion and recovery after device loss. Inspect stored records, queues, logs and backups for synthetic plaintext markers and excluded credentials. Verify zero automatic model calls. Revisit before syncing artifacts, files, schedules or shared accounts.
