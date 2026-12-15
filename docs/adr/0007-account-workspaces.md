# 0007 — One local workspace per account and service origin

**Adopted in 0.1.16.** Extends [workspace access](0006-workspace-access.md).

## Context

The shared database let a second account on the same OS profile open the first account's history. A filter on conversations alone would leave attachments, tool grants, schedules and provider credentials shared.

## Decision

After verification, the [Go account bridge](../../apps/desktop/account_bridge.go) hashes the normalized account origin, a zero byte and the server-issued user ID. The [workspace host](../../apps/desktop/workspace.go) opens one local directory and provider credential namespace for that digest. A new account starts empty. The earlier shared database, attachments and credentials remain in place and are never claimed automatically.

A verified refresh for the same identity reuses the current services. Sign-out, confirmed revocation or switching accounts blocks new workspace calls, drains calls already in progress, stops scheduling and cancels active runs before releasing the database. Logging back in restores the saved schedule definitions and applies their missed-run policy. A notification can select a record only in its owner's workspace.

## Consequences

Closing the window locks page access immediately. The native process keeps local scheduling active and checks the mounted account once a minute while the page is locked. Confirmed revocation, a different owner or a credential storage failure stops scheduling and closes the workspace. A temporary service outage leaves the workspace mounted. Only a new foreground verification can unlock the page. Appearance remains local to the OS profile. The digest separates application state and provides no protection against direct access by the same OS user. Revisit this choice if the product needs workspace sharing or encrypted storage.
