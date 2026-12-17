# Local storage

**Local storage contract.** The desktop uses a [Go-owned SQLite store](../internal/storage/sqlite/store.go) with its own [schema](../internal/storage/sqlite/schema.go). The cloud migration commands apply only to [PostgreSQL](../packages/db/src/schema.ts). The lifecycle requirements below include [unfinished file cleanup](plans/0.1.1.md#managed-files-and-text-excerpts).

## Location and ownership

Go [resolves the data directory](../internal/storage/location.go) under `com.kipivo.desktop`. On macOS this is `~/Library/Application Support/com.kipivo.desktop`. Linux uses `$XDG_CONFIG_HOME/com.kipivo.desktop` or `~/.config/com.kipivo.desktop`. The credential service names are `com.kipivo.desktop.account` and `com.kipivo.desktop.provider.<owner-digest>`. Earlier Next profiles and credentials are not imported. Keep the database, managed attachment directory, and recoverable backups outside the app bundle. Never inspect a Canary data directory. Tests use temporary directories and a fake credential store.

Each verified account uses `profiles/<owner-digest>/` under the Next root. It contains `kipivo.db`, managed files, and the pending theme sync queue. Model defaults use a per-workspace storage key. The native session credential and cleanup markers are separate from the provider keys. The [ownership decision](adr/0007-account-workspaces.md) covers previous installations and the sign-out lifecycle.

One desktop process coordinates writes. Multiple windows use the same services. Establish exclusive writer ownership before recovery so another instance cannot mark live work interrupted. If ownership cannot be acquired, show a clear error or route to the running instance.

The [CLI status query](../internal/storage/sqlite/status.go) opens an existing profile with SQLite `mode=ro`, checks the schema version and reads committed data including the WAL. It never takes the application writer lock or runs recovery or migrations. SQLite may need its [WAL and shared-memory files](https://www.sqlite.org/wal.html#read_only_databases) for a live database.

macOS uses Keychain and Linux uses Secret Service. The default stores never fall back to a local file. If an old `vault/` entry exists for a reference, there is no reliable way to order it against the OS copy. Sign in again or re-enter the affected API key under model settings. Successful replacement or deletion in the OS store clears only that legacy entry. Removing the last entry removes both the ciphertext and the adjacent key. Other accounts remain isolated. Platforms without a supported credential service keep new credentials only in memory.

If the old vault key is missing or the ciphertext is damaged, the app cannot identify which OS credentials are current. Sign in again and re-enter the affected model keys. Each successful OS replacement publishes an empty private marker in `vault/` named after a hash of its service and reference. The marker allows that entry to be used after a restart and is removed on deletion. Other entries remain unverified. The damaged file stays intact. Unsafe paths and permission errors still block recovery.

### Development storage

[`bun run dev`](../README.md#isolated-native-development) reads the repository’s [`kipivo.dev.yaml`](../kipivo.dev.yaml). Both storage types isolate the native theme, sign-out markers, profiles, attachments and WebView session. The CLI still inspects the default workspace unless given `--data-dir`.

- `sqlite` uses `com.kipivo.desktop/dev/`. The account client must verify a session before opening a chat profile, so it shares a separate `vault/credentials.db` with the provider stores. Each secret is encrypted with AES-256-GCM and bound to its service and reference. The database and adjacent `.vault.key` use mode `0600` in a `0700` directory. Anyone with both can recover the secrets. Sign out to remove the session and remove a provider to delete its key.
- `system` uses `com.kipivo.desktop/dev-system/` and the OS credential namespace `com.kipivo.desktop.dev.*`. Switching the setting leaves the other development workspace intact.

The first SQLite startup imports the previous development file `dev/vault/credentials.enc` in a transaction. The importer retires the file after commit and does not replay it once the schema is initialized. It never imports the default workspace’s vault. Quit the development app before resetting its local data. Keep the database and key together. MyGo manages WebView storage separately.

## Logical records

SQLite schema version 7 includes `conversation_drafts` and `schedule_retries`. A draft belongs to one local conversation. Its text is saved by default and excluded from cloud sync. Clearing the composer deletes the row. Accepting an interactive send removes the matching draft in the run transaction. Deleting the conversation cascades to its draft. A retry links a new attempt to the original failure without changing the next automatic due key.

| Record                     | Essential data and invariant                                                                                                                                                                              | First phase |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Default Bot                | Stable profile-scoped ID, revision, instructions and default model reference. Initialize once.                                                                                                            | 1           |
| Conversation               | ID, required Bot ID, title, active leaf message ID, selection revision, last activity and next timeline position                                                                                          | 1           |
| Message                    | ID, conversation ID, immutable parent message ID or root, role, position, optional producing run ID, completion state, optional `lastSelectedChildId` hint and optional `localEdit` overlay               | 1           |
| Message part               | Message ID, ordinal, kind and content or a managed reference. Unique per message and ordinal.                                                                                                             | 1           |
| Provider                   | ID, model endpoint, display metadata, credential reference. No raw key.                                                                                                                                   | 1           |
| Run                        | ID, input message, client request ID and request fingerprint, Bot revision, trigger, model and capability revisions, settings, status, timing, usage, error code, last sequence and optional previous run | 1           |
| Run event                  | Unique pair of run ID and sequence, kind and minimal update data                                                                                                                                          | 1           |
| Tool call                  | ID, run ID, initial position, tool identity, argument digest, outcome, bounded result and sources                                                                                                         | 2           |
| Approval                   | ID, immutable proposal reference and argument digest, deadline, policy revision, decision and resolution time                                                                                             | 2           |
| Grant                      | Profile, Bot, trigger, capability, constraints, scope and scope ID, policy revision, expiry and revocation                                                                                                | 2           |
| Named Bots and attachments | Additional Bot profiles, versioned settings, managed file metadata, owners and references                                                                                                                 | 3           |
| Schedule and occurrence    | Policy reference, time zone, due instant, unique occurrence key and linked run                                                                                                                            | 4           |

Use distinct identifiers for three ordering problems. Conversation positions order visible items across runs. Run sequences order updates inside one execution. Part ordinals order blocks within one message. Assign positions when items are created. Update the same tool row on completion. Wall-clock times are useful for display, but concurrent operations can finish in any order.

## Branch and Bot invariants

Initialize a single default Bot for each local profile. Opening the same profile again reuses its ID. Resolve an omitted Bot ID on creation to that record. Named Bots added later have independent IDs and grants.

Validate parent links and the selected endpoint against the same conversation. Traverse parents for [model context](context.md). A conversation position orders display items only. Keep a stored path reconstructible even when events are compacted. Scope summaries to the covered path and invalidate them when source data is deleted.

Tie [grants](permissions.md#grant-identity) to a non-null trigger from the start. Snapshot model settings without secret material. Revocation and policy changes remain live checks throughout the run.

## Local plan results

[Schema 17](task-execution.md#sqlite-schema) introduced tasks, ordered attempts,
step checkpoints and immutable artifacts in each account's SQLite database.
Schema 18 rebuilds `task_runs` to add [replay](adr/0011-plan-replay.md).
The upgrade preserves existing attempt kinds and verifies foreign keys.
After an edit, one step can have results from several producing runs.
Each successful step retains up to 128 KiB of UTF-8 text. A report references
the original assistant message. Reused checkpoints reference the original
artifact and add no charge. Deleting a referenced model call alone fails.
Deleting the conversation in one statement clears all related records. Both
single and bulk deletion skip active work at the database write boundary.

Schema 19 indexes the usage, tool and approval events needed for a
[conversation snapshot](adr/0022-event-delivery.md). Schema 20 adds a
workspace index ordered by creation time and task ID. UTC timestamps are
compared without the trailing `Z` so a whole second precedes its fractional
values. [Explicit restore](adr/0011-plan-replay.md#plan-lineage-and-explicit-restore)
records the source attempt separately from the new revision’s parent.
Step origins keep unresolved calls visible after a deleted step returns
with a new ID. The workspace list and trace project existing records.
Deleting the conversation also removes restore provenance.

Schema 21 allows `model_settings.max_output_tokens = 0` for [automatic output](providers.md#model-settings).
It preserves every saved positive limit, including 4,096, along with tool settings,
token counters and endpoint invalidation. A profile opened at version 21 requires
a compatible owner on subsequent launches.

[Schemas 22 and 23](../internal/storage/sqlite/schedule_migration.go) introduce
versioned schedule definitions and optional per-occurrence budgets. Zero uses
the reviewed model’s own limits. The v23 migration preserves all positive
values, including 8,000, because earlier definitions lack a flag distinguishing
a prefilled amount from a user choice. Each result shows the budget of its own
revision even after a later edit.

Migration preserves historical messages and calls. Earlier runs have no
checkpoints. The read-only CLI never upgrades a profile. Do not lower
`user_version` to run an older binary. See [rollout and rollback](plans/task-execution.md#rollout-and-rollback).

## Transaction boundaries

| Operation           | Commit together                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send                | Validate the selection revision. Commit the deduplication key, user message with parent, parts, new selected endpoint, parent `lastSelectedChildId` hint, new revision, queued run, first event and conversation activity.                              |
| Select version      | Check the expected revision, resolve the target leaf (following `lastSelectedChildId` when switching a sibling branch, or using the explicit ancestor endpoint), update hints and persist `activeLeafMessageId` with a new revision. No run is created. |
| Save local edit     | Validate the target is an assistant message in the conversation and persist or clear its `localEdit` overlay without altering generated parts or selection revision.                                                                                    |
| Regenerate          | New run referencing the existing input and previous run, chosen model settings and first event. Preserve previous answers and keep `activeLeafMessageId` unchanged until the first answer part commits.                                                 |
| Stream              | Commit appended content, event and cursor advancement. The first part creates the answer under the input, selects it and updates the input's `lastSelectedChildId`. A terminal write includes final buffered text.                                      |
| Approve             | Consume a pending decision once, record its scope and update the waiting state. Check the current policy again before external dispatch.                                                                                                                |
| Finish              | Final run state, outstanding decision invalidation, run-grant expiry and terminal event. Keep zero-chunk failed/cancelled runs queryable by `inputMessageId` so recovery UI survives reload.                                                            |
| Delete conversation | Reject or cancel any active run first. Remove the conversation, all branches, runs, events, approvals, conversation-scoped and narrower grants, derived summaries and unreferenced managed files.                                                       |
| Recover             | Mark abandoned active runs interrupted, expire their pending decisions and flag uncertain external outcomes                                                                                                                                             |

Enforce request uniqueness within the local profile and at most one active run per conversation. Serialize each claim using the database. A transaction cannot make an external network request atomic with SQLite. Persist intent before an external effect and record the confirmed outcome afterwards. An unanswered intent needs reconciliation.

Materialized messages serve history even after old events are removed. Compact only once a complete snapshot exists. A stale subscriber uses the [snapshot fallback](runtime.md#delivery-and-recovery).

## Migration and recovery

- Track schema versions in the local store. Test both an empty installation and upgrades from every supported version. Refuse to write a newer unknown schema.
- Before a destructive upgrade, create a consistent SQLite backup with the writer coordinated. Verify it can be opened. Apply the migration transactionally where supported.
- On failure, keep the original and backup available. Explain recovery to the user. Never silently replace the store with an empty file. Restore into a separate location and verify it before switching.
- Treat backups as sensitive user data. Define retention, user-initiated deletion, and encryption requirements before shipping the first release with real history. OS credential storage alone does not encrypt chat content.

## Data lifecycle

A removed provider key must disappear from the credential store. Previous messages keep the model label and remain readable. Copy selected attachments into managed storage only with permission. Delete a managed copy once no live item references it. Leave the original user file untouched.

Before deleting a conversation, resolve active work and confirm the scope. Remove every branch, its runs, messages, derived summaries, events, approvals, conversation-scoped and narrower grants, search entries and orphaned managed files. Keep unrelated Bot grants intact. Document any backup retention separately. Cloud deletion requires a distinct propagation policy before sync can ship. Never silently upload local history during sign-in.
