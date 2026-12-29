# ADR-0013 — Desktop identity selection and on-device transfers

## Status and context

Implemented. The desktop used a shared guest storage key before sign-in. A user who added a model key could start a conversation without knowing which history or task list would open next. A shared preference timestamp also allowed a later sign-in to upload local custom instructions.

People who use their own provider or a local tool need to be able to work without a Kipivo website. The existing [device flow](../../internal/host/account_device.go) already verifies an account for users who want preference sync.

## Decision

The [Go host](../../internal/host/account.go) resolves an identity before opening a workspace. The [WebView](../../apps/desktop/src/features/onboarding/identity.tsx) follows the host state.

| State      | Available actions                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `setup`    | Choose a local profile or start device authorization at the configured site. Cancel authorization before selecting a local profile. |
| `local`    | Work under the persistent device profile. Sign in later from account settings.                                                      |
| `signedIn` | Work under the verified issuer and user. Synchronize account preferences and optionally transfer local data.                        |
| `offline`  | Retry a storage or verification failure. A user with an unverifiable saved token can explicitly sign out.                           |

The host checks workspace revisions on reads and writes. While the window is locked it has no project, task lease, chat or terminal. A transient network failure while refreshing a previously verified, unchanged token preserves the open workspace. Revocation or sign-out returns the user to setup. Switching identities releases grants, clears drafts and ends the previous window's task lease.

[Local selection](../../internal/host/local_identity.go) and [session changes](../../internal/host/account_store.go) share a file lock. A valid session takes precedence over the selection in `sessions/local.json`. New profiles get a random identifier. Existing local libraries and queues retain the legacy `guest` owner so their locks and pending work remain valid. The UI never chooses a storage key.

Each account has its own preference cache. The local profile keeps its settings and the Rust settings mirror. All identities on the same desktop installation share model connections and approved tool locations. Local custom instructions do not seed an account.

[Transfers](../../internal/host/account_import.go) require independent native approvals. The host verifies the recipient again after each approval and checks the saved identity under lock. Copying saved chats enables account history, merges without overwriting existing chats, and leaves local originals intact. A private conversation in memory blocks the operation. Moving eligible tasks reassigns them in one queue transaction and clears permission to run after exit. Active schedules, unresolved work and linked working copies keep their original owner.

## Explicit non-goals

- No mandatory website registration, changes to CLI startup or new authentication service.
- No upload of chat libraries, task results or model keys as part of sign-in or transfer.
- No OS user isolation. Anyone with access to the same OS account can use the local profile. Profiles organize data and consent within that installation.

## Consequences and verification

An existing installation with only local data needs one explicit choice after upgrading. A new account starts with its own preferences, so unsynced instructions from the former shared file stay local. A signed-in user must sign out before choosing the local profile again.

The [host tests](../../internal/host/local_identity_test.go) cover concurrent selection, legacy storage and recovery. [Desktop tests](../../apps/desktop/account_test.go) cover pre-selection reads and writes, offline startup, sign-out, account sync and independent transfer approvals. The [WebView scenarios](../../apps/desktop/desktop_e2e_test.go) exercise both identity choices with a real desktop window.
