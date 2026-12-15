# 0001 — Independent desktop shell and account service

**Adopted.** This decision covers the desktop startup and service boundary in the [current code](../../ARCHITECTURE.md#what-runs-today).

## Context

The offline shell now opens to the login screen when a session cannot be verified. [ADR 0006](0006-workspace-access.md) governs workspace entry. Development uses Bun and Vite, while a packaged installation should start without requiring a JavaScript runtime, a local server port, or an account.

## Decision

Embed the prerendered client in MyGo. Use generated bindings for native operations. Run the account API as an independent Bun service with Nitro, Hono, oRPC and Better Auth. Keep PostgreSQL access on the server.

## Alternatives and consequences

A bundled JavaScript server would simplify reuse of server-side route handlers. It also adds packaging, process supervision and startup coordination. A remote web shell makes releases independent of desktop builds but makes availability depend on the network. The static shell keeps the launch path short at the cost of separate browser and native checks.

The packaged app can use only embedded assets and routes that resolve in its custom scheme. Verify direct navigation and refresh when extending the [desktop shell](../desktop.md). Desktop authentication requires a separate integration test.

## Revisit when

Reconsider execution placement if the primary product becomes hosted collaboration or always-on remote agents. Recheck package size, cold launch, offline behavior and the account requirement against the current shell before introducing another runtime.
