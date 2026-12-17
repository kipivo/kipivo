# 0026 — Share one profile runtime across embedded and daemon modes

**Adopted · 2026-12-17.** Extends [account workspaces](0007-account-workspaces.md), [daemon ownership](0008-pi-and-daemon.md) and [event delivery](0022-event-delivery.md).

## Context

Users can close a window while work continues, switch accounts, or reconnect a GUI to an existing daemon. A profile has a single SQLite writer. A failed switch must leave the page locked, release the previous writer and retire the previous subscription. Both execution modes need the same recovery order and provider settings. An exported helper on a bridge must never implicitly become a daemon command.

## Decision

The [account host](../../apps/desktop/workspace.go) verifies identity and serializes profile replacement. It keeps the addresses of MyGo receivers stable. It clears page access before replacing the backing services and waits for in-flight calls and event delivery to finish. A window lock only removes page access. A remote GUI quitting detaches from its daemon. Explicit sign-out requests a lock.

The process holding the writer opens one [profile runtime](../../internal/workspace/runtime.go). It recovers interrupted runs, restores configured providers and reconciles scheduled occurrences before dispatch can start. The host installs event listeners first. Shutdown stops the scheduler, cancels runs, drains occurrence observers and releases SQLite. Opening a remote GUI creates no second runtime.

The [page gate](../../apps/desktop/session_gate.go) and [daemon](../../apps/desktop/daemon.go) share [explicit routes](../../apps/desktop/workspace_rpc.go) with typed handlers. The GUI retains notification focus. Daemon control and detached CLI requests remain outside the page routes. Local RPC v5 rejects ambiguous envelopes and validates arguments before dispatch.

## Alternatives and consequences

Keeping assembly in desktop receivers makes recovery depend on UI wiring. Always requiring a daemon adds another process to the default offline path. A shared Go package supports both modes without a service dependency, wire format change or schema migration. Adding a workspace method now requires a deliberate route decision. Revisit this boundary if multiple independent writers per profile or a remote execution service become product requirements.

## Verification

[Runtime tests](../../internal/workspace/runtime_test.go) cover failed startup, recovery ordering and the writer lock. [Mount tests](../../apps/desktop/workspace_host_test.go) cover failed replacement and reused bindings. [Route tests](../../apps/desktop/bridge_operations_test.go) compare the callable surface with the registered operations. The [offline package check](../../tools/native-smoke.swift) verifies incomplete sign-out and unavailable credential storage.

On macOS arm64, a local 0.1.23 build restored two disposable accounts in the order A → B → A using an isolated home, a temporary dedicated keychain and a loopback account service. Each embedded launch held only the expected database lock and released it on quit. Repeating the sequence with a separate daemon kept the lock through GUI exit and released it on daemon shutdown. B could not recover A's CLI receipt. After restart, A recovered the same receipt and a matching retry left one completed fixture run and two messages. These checks covered process and storage behavior. Visual inspection and live model traffic were outside the test.
