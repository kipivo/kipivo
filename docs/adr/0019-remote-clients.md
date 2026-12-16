# 0019 — Pair remote clients with explicit, revocable capabilities

**Proposed · 2026-12-16 · P3.** Requires a qualified [local owner](0018-daemon-first.md) and a separate security review before any network listener or relay ships.

## Context

A user away from home wants to inspect a long task on their Mac and decide whether to approve a pending disclosure. The current [local transport](0008-pi-and-daemon.md#background-mode) trusts the OS user. A phone or browser introduces a different device, a network path and a new risk of persistent access.

## Proposed decision

Keep execution, credentials, local files, tool dispatch and the approval ledger on the host. Offer an opt-in remote gateway with a narrow operation list. Keep the local socket private. Account sign-in, knowledge of a host address and participation in [encrypted sync](0020-encrypted-sync.md) grant no remote capabilities.

1. Pair a named device through a short-lived, single-use invitation and explicit confirmation on the host. Bind access to the device, verified workspace, allowed operations and expiry. Show connected devices and allow individual revocation.
2. Begin with redacted task status, progress and interruption notices. Require separate review for reading results, submitting prompts, cancelling work or deciding approvals. Omit raw files, arbitrary RPC access, shell access, credential values and unrestricted trace exports.
3. Authorize every request on the host. For approval, present the actual destination, purpose, disclosure, expected effect and cost risk. Bind the decision to the exact pending operation, input digest and expiry. Reject changed inputs, stale identities and previously settled decisions. Apply the same local grant checks before dispatch.
4. Reconnect from scoped cursors. Reconcile uncertain submissions by request ID. Disconnecting a viewer leaves host work running. Revocation invalidates active sessions and queued commands. A locked or unavailable host cannot accept new remote work.

## Alternatives and consequences

A general RPC tunnel would expose local capabilities beyond the user's decision. A cloud replica would require independent retention and conflict rules. Host-mediated access keeps one execution owner but requires a reachable host and device lifecycle management. Any relay design must specify which metadata remains visible and how endpoints authenticate each other.

## Verification and revisit

Before adoption, review transport protection, pairing and recovery, device key storage, replay resistance, browser origin checks, idle expiry and audit retention. Test expired invitations, an unpaired device, replayed approval, local and remote decisions racing, disconnect after acceptance, sign-out and revocation during reconnect. Require at most one accepted effect. Revisit if offline queues, shared workspaces or unattended remote administration become requirements.
