# 0006 — Require a verified session for workspace access

**Adopted.** Extends [the independent desktop shell](0001-local-first.md). The shell still starts offline. Opening a workspace now requires an account.

## Context

The previous shell opened conversations immediately. Account access lived inside settings. A signed-out launch should expose only authentication, app identity and appearance controls.

## Decision

The [shared layout](../../apps/desktop/src/layouts/app/app-layout.tsx) waits for session verification before mounting protected routes. The login screen has no guest path. A successful registration must establish a session before opening the workspace. The [native middleware](../../apps/desktop/session_gate.go) rejects workspace calls without a verified session. The host specifies the trusted service origin. Browser requests use the same-origin proxy.

## Consequences

A cold start needs the account service to open saved conversations. After verification, a temporary network failure leaves the current workspace usable. Logout or confirmed revocation locks it again. An overlay alone would allow protected views to load data during verification.

[ADR 0007](0007-account-workspaces.md) replaces the original shared workspace and background job policy. This decision still governs session verification and the login shell.
