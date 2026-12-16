# 0023 — Verify local backups before replacing a workspace

**Proposed · 2026-12-16 · P1.** Extends [local storage](0002-local-store.md) and [account isolation](0007-account-workspaces.md). This is local disaster recovery for one verified account on the same device. [Device sync](0020-encrypted-sync.md) has a separate trust model.

## Context

A user needs to recover conversations, task results and managed files after a failed upgrade or disk problem. The [SQLite owner](../../internal/storage/sqlite/store.go) holds a profile lock, checks schema versions and runs transactional migrations. The [v18 migration](../../internal/storage/sqlite/schema.go) rebuilds the task attempt table. A successful transaction can still leave the user needing an earlier copy. The [storage guide](../storage.md#migration-and-recovery) describes backup requirements. There is no verified restore workflow today.

## Proposed decision

Start with a recovery point before a destructive migration of an existing workspace. Add user-requested local snapshots through the same path. The Go owner controls the location, checks available space and serializes maintenance with startup, sign-out and upgrades.

### Capture and verify

1. Hold exclusive ownership, block new admissions, pause scheduling and file cleanup, and wait for writes to settle. Defer a requested backup while work is active. At startup take the recovery point before any destructive migration or recovery write.
2. Use a consistent SQLite snapshot that includes committed WAL changes. Copy only the [managed attachments](../../internal/storage/sqlite/workspace.go) referenced by that snapshot. Resolve each inside the managed root and verify its size and digest. Never follow an untrusted path or copy the original user directory.
3. Bind the snapshot to the Next workspace identity, format and schema versions, capture time, database digest and file inventory. Exclude OS credentials, development vaults, session and sign-out state, sync queues, sockets and locks. Treat the database itself as sensitive, including drafts, prompts and historical permissions.
4. Build in private staging. Verify the database offline with integrity and foreign key checks plus file and task references. Publish only a complete generation. If a required backup fails, stop before migration, preserve the source and report the failure.

### Restore without resuming work

- Verify the account, service origin, snapshot integrity and supported schema before opening a separate candidate. Migrate only that copy. Disable normal startup callbacks, file cleanup and outbound traffic. Show the recovery date, affected data and possible loss of newer work before confirmation.
- Retain the current generation until the replacement reopens successfully. Keep a maintenance lock outside the data being exchanged. Record a recoverable switch so a crash selects one complete database and matching files. Recheck identity before switching. On failure keep the original available.
- Start a fresh mount and invalidate old [read cursors](0022-event-delivery.md) and pending client submissions. Historical receipts only describe the snapshot date. Later calls, spending and revocations may be absent. Keep restored tasks read-only until reconciled. Never infer available budget from a rolled-back ledger.
- Keep schedules paused, expire pending approvals and disable restored grants, extension bindings and provider connections until reviewed. Reconcile interrupted work locally. Revalidate managed paths and cleanup records before allowing deletion. Restoration sends zero model, tool or scheduled requests.

### Retention

Show which recovery points can still contain deleted content, how much space they use and how to remove them. Bound retention by age and size while protecting the last verified rollback point during an upgrade. Define encryption, key recovery and deletion behavior before enabling backups for real profiles. Portable export and cross-account import remain out of scope.

## Alternatives and consequences

Copying a live database file can omit committed changes or pair it with the wrong files. A full profile copy includes unrelated authority and transient state. Verified generations require extra disk space and maintenance time but keep rollback independent of the application bundle.

## Verification and revisit

Use disposable profiles with recent WAL writes, attachments and several attempts. Test disk exhaustion, a missing file, a damaged database, the wrong account, a newer schema, interruption at every switch boundary and a deleted grant. Verify one usable generation, intact references, no automatic dispatch and no access to a second profile. Revisit if measured size or downtime warrants incremental snapshots.
