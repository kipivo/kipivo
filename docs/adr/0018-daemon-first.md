# 0018 — Make the local daemon the single execution owner

**Proposed · 2026-12-16 · P3.** Would change the default in [ADR 0008](0008-pi-and-daemon.md#background-mode) if adopted. The tray process remains the default today.

## Context

A user starts a long plan, quits the desktop application and wants to watch it or respond to an approval in the terminal. Today the desktop binary can start with `--daemon` and own the profile before the GUI connects. The [CLI](../../apps/cli/daemon.go) already has a subset of commands. A default background owner changes process lifetime, upgrades and sign-out behavior.

## Proposed decision

Move execution into one local Go daemon per mounted workspace. Keep the window, tray, CLI and future launchers or IDE integrations as clients of the same owner. Retain Pi as a bounded worker per run. Separate the ownership decision from the choice of a dedicated `kipivod` binary or a desktop subcommand.

- **Ownership.** Require the profile lock before opening the writer, reconciling interrupted runs or starting the scheduler. Only the owner handles model credentials, grants, admission, capacity, cancellation and durable writes. Clients present account and device UI. A failed connection cannot authorize a competing embedded writer.
- **Transport.** Extend the [local Unix socket](../../internal/localrpc/socket.go) with version negotiation, workspace identity checks, typed operations and bounded event subscriptions. Preserve file permissions and peer checks. Reject incompatible clients before mutation. Keep the transport local to the OS account.
- **Commands.** Provide equivalent reviewed run, watch, stop and approval flows from the GUI and CLI. Bind mutations to explicit run or request IDs. A watch reconnects from a committed cursor and rereads state after a gap. An approval names one pending operation and expires with it. Preserve the existing scheduled scope for detached commands.
- **Lifecycle.** Closing a client detaches its view. Quitting the owner is explicit and follows a documented drain or cancellation policy. Recheck the verified identity on attach. Lock access on sign-out, confirmed revocation or owner change, stop scheduling and release the workspace under [ADR 0007](0007-account-workspaces.md). Never resume uncertain effects on startup.

### Migration

First prove feature parity in optional daemon mode. Exercise the same [admission and receipt rules](0021-command-admission.md), [independent subscriptions](0022-event-delivery.md) and [workspace limits](0024-resource-governance.md) in both modes. Then offer an explicit background mode with visible status, stop and upgrade controls. Consider changing the default only after measuring startup, idle cost and recovery. A fallback to embedded mode requires a confirmed owner shutdown and a newly acquired profile lock.

## Alternatives and consequences

Keeping the current default avoids supervision and upgrade costs. Starting a writer in each client creates conflicting scheduling and recovery authority. Neither [remote connectivity](0019-remote-clients.md) nor [sync](0020-encrypted-sync.md) is required for local execution.

## Verification and revisit

Race two launchers, quit and reconnect the GUI mid-run, lose an admission receipt, repeat an approval, miss events, switch accounts and attempt a protocol downgrade. Verify one writer, one schedule claim, one accepted dispatch and no access to the previous profile. Revisit the default only when background continuity and multiple active clients justify the operational cost on supported platforms.
