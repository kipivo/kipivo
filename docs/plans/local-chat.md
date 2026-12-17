# Phase 1 · A conversation that reopens offline

[Roadmap](../../ROADMAP.md#conversation-recovery) · [Controls](../interactions.md#proposed-chat-controls) · [C1–C11](../verification.md#phase-1--local-conversation) · [E08–E12](../e2e/local-chat.md)

**Acceptance target.** A user can create a conversation, send a question, stop or retry an answer and reopen the selected version after quitting. Account login, network tools, embeddings, plugins and sync stay outside this milestone.

## First runnable example

Use one temporary Next profile, one default Bot and a deterministic text fixture. Create a conversation, send a short question and quit after the answer finishes. Stop the fixture and the account API. Reopen the packaged app. The question, answer and selection must survive with no outbound request.

This example exercises React → generated MyGo client → Go service → SQLite. Keep the fixture behind the [provider interface](../providers.md). A static UI transcript would skip the persistence and recovery paths that this example is meant to test.

## 1.1 Open the local store

**Implemented baseline.** [ADR 0002](../adr/0002-local-store.md) records the choice of `modernc.org/sqlite`. Revisit the [contract questions](contracts.md) when changing the schema. Use the following criteria for any driver replacement.

- **Candidates to compare** — CGO-backed `github.com/mattn/go-sqlite3`, pure-Go `modernc.org/sqlite`, and WASM-backed `github.com/ncruces/go-sqlite3`.
- **Hard selection criteria** — Cross-platform Go build/CI complexity (CGO vs CGO-free), built-in FTS5 support (required for phase 3 local search), transactional migration behavior, recovery from an interrupted upgrade, future path for at-rest encryption (such as SQLCipher or OS-level volume encryption), plus app/DMG size deltas and cold/warm startup samples using [comparable measurements](../observability.md#release-measurements). Record the choice in [ADR 0002](../adr/0002-local-store.md).

- Go resolves the Next data location, acquires exclusive writer ownership and validates the schema before recovery. A second process cannot interrupt a live writer's runs.
- Initialize the default Bot once. Add the [records](../storage.md#logical-records) used by this slice as their behavior lands. Keep credentials out of SQLite.
- Close and reopen the store. Verify stable IDs, cross-conversation parent rejection and recovery from a failed migration. A newer unsupported store must remain untouched.
- Record the local data lifecycle policy (backup retention count/age, user-initiated backup deletion, and at-rest encryption stance) in [storage](../storage.md#migration-and-recovery) before real user history is written to a release build.

**Evidence** — C1, C2 and C11 with a temporary profile, plus the recorded driver comparison and local backup/encryption decision.

## 1.2 Restore a conversation through the bridge

Implement create, list, get, select and delete (`BulkDeleteConversations` for one or more IDs) using the [proposed bridge](../runtime.md#proposed-bridge). Keep migration work and database types inside Go. Regenerate the client after changing bindings. Render loading, empty, populated and recoverable error states. A missing or deleted selection returns to the list.

Use a fixture to populate a completed turn through the same repositories. This slice can prove the read and deletion paths before streaming exists. Do not count a seeded turn as a successful Send. Check [E08](../e2e/local-chat.md#e08-local-history) again with a real accepted send after 1.3.

## 1.3 Own the run in Go

Implement start, snapshot, watch and cancel with the deterministic adapter. Commit the accepted intent before invoking the adapter. The view keeps its draft until acknowledgement and owns only its subscription. Use the [run state machine](../runtime.md#state-transitions) and [transaction boundaries](../storage.md#transaction-boundaries).

| Incoming event                                               | Durable outcome                                           | Expected UI or traffic                                   |
| ------------------------------------------------------------ | --------------------------------------------------------- | -------------------------------------------------------- |
| First valid intent                                           | One user message and one queued run                       | Acknowledgement replaces pending input with one question |
| Same request ID and same intent after a lost acknowledgement | Return the original run ID before busy or revision checks | No second generation                                     |
| Same request ID with changed input                           | `REQUEST_CONFLICT`, no write                              | Preserve the draft                                       |
| New ID while another run owns the conversation               | `RUN_BUSY`, no second run                                 | Offer to return to the active run                        |
| New ID with a stale selection after the run ends             | `STALE_SELECTION`, no write                               | Refresh the selected path before retry                   |
| View reload                                                  | Snapshot and replay from its cursor                       | Resume the same run, never resend                        |
| Process restart after checkpoint                             | Recover the unfinished run as interrupted                 | Keep saved text and offer an explicit retry              |

**Evidence** — C3–C6 and C10. Exercise [E10](../e2e/local-chat.md#e10-send-once) and [E11](../e2e/local-chat.md#e11-stream-and-recover) with the fixture paused at each boundary.

## 1.4 Qualify one streaming provider

Select the first adapter against the intended endpoint, supported streaming format and cancellation semantics. Use a credential reference and the OS credential store. Allow a user to remove the credential without losing history. No live provider is required for repeatable checks.

**macOS signing note.** Local builds currently use ad hoc signing, which changes the binary's CDHash on every rebuild and can cause macOS Keychain to re-prompt or refuse access to entries saved by a prior local build. Automated tests always use the fake credential store. For manual Keychain acceptance on macOS, either sign local builds with a stable local development certificate or test credential persistence across restarts of the **same** signed artifact. Never fall back to storing raw keys in SQLite.

Before accepting a send, reject known incompatible input and an impossible [context budget](../context.md#budget). Revalidate immediately before dispatch. If a required resource disappears after acceptance, end that run with a [safe error](../errors.md) and preserve its input. Keep the chosen model stable across reconnects.

**Evidence** — C7, C9 and C10 plus [E09](../e2e/local-chat.md#e09-model-setup). Record endpoint and model identifiers only in an approved, redacted form. Qualify any live endpoint separately from the fixture.

## 1.5 Keep answer versions independent

Use immutable parent links, deterministic subtree restoration on branch switches, and a selection revision. Regeneration reuses the original question and surfaces zero-chunk failures alongside the turn without losing the prior selected answer. Editing and sending a question creates a sibling question. Copy and persisted local answer edits (`Chat.Invoke` with `answer.edit`) always target the selected answer while leaving the original generated content and model context intact. Restore the selected path, sources and measurements together.

Use `BulkDeleteConversations` even for a single conversation. Report active conversations separately and cascade each committed deletion across all branches, runs, events and local edits.

**Evidence** — C6 and C8 plus [E12](../e2e/local-chat.md#e12-edit-and-send) (covering both cancelled and saved local answer edits). Repeat the first runnable example using the second model. Stop the model fixture and API before reopening. Keep the browser fallback and [offline shell](../e2e/foundation.md#e03-offline-package) working throughout.
