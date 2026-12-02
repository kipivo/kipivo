# Deployment and Operations

[Architecture Overview](../ARCHITECTURE.md)

## Usage and Operations

- `usage.summary` and `GET /api/workspaces/:workspaceId/usage.csv` reuse workspace membership auth: members view their own usage while owners and maintainers view workspace aggregates. Accounting rolls up by UTC day, week, and month. Account, workspace, and Credits threshold alerts deduplicate per billing period via notification event keys and reuse Expo Push.
- Web `/ops` and control-plane ops APIs authorize only verified full sessions whose email matches `KIPIVO_OPS_ADMIN_EMAILS`. Ops queries use strict metadata/aggregate allowlists. Every ops mutation appends a reason-bearing `ops_audit_logs` entry in the same transaction; audit rows forbid application-level updates and deletes.
- Newly registered local Runners record `runners.registered_by_user_id` (set to null on account deletion). Freezing an account destroys active sessions, stores short-lived session digests to reject frozen tokens, revokes runner tokens, returns `403` on frozen RPC/WebSocket access, and disconnects affected online runners via Redis after commit.
- Freezing quarantines all runners in the user's personal workspace, local runners registered by that user across workspaces, and legacy unattributed local runners in team workspaces where the user holds `owner` or `maintainer` (never in workspaces where they are only a `member`). Team-shared Sandboxes are not destroyed by an individual account freeze. Audit logs record affected `runnerIds`. Unfreezing requires re-authentication, and revoked runner tokens must be re-registered by an unfrozen `owner` or `maintainer`.
- API and Web structured request logs use `evlog` with fixed field schemas. Bounded, redacted telemetry is sent to PostHog, OTLP, or SLO webhooks only when explicitly configured. Client diagnostics are opt-in via the control-plane diagnostics endpoint and never upload raw error strings, absolute paths, or workspace content.

### Health Checks and Metrics

`GET /healthz` checks PostgreSQL and Redis concurrently with a 2-second timeout; it is public, uncached, and reports dependency readiness only. `GET /metrics` activates only when `KIPIVO_METRICS_TOKEN` is set, validates Bearer auth, and returns aggregated Prometheus metrics; both Railway and self-hosted public Caddy return `404` for `/metrics`.

## Self-Hosting and Desktop Distribution

Production deployments use Caddy for same-origin HTTPS. Web builds TanStack Start SSR and static assets with Nitro's Bun preset and serves directly from `.output`. The control plane runs on native `Bun.serve` for API, SSE, and Runner WebSockets, with a dedicated migration step managing database schema updates. PostgreSQL, Redis, and attachment storage stay on private container networks and persistent volumes. Public `/healthz` checks control-plane network dependencies, while `/readyz` additionally verifies required application schema tables. The Railway gateway probes `/gateway-healthz` and the Web service exposes its private `/healthz`. Request and security-audit logs emit JSON correlated by request, workspace, and run IDs.

Desktop release workflows upload installers to draft releases in the public distribution repository. Clients accept HTTPS updates only and verify packages against a compile-time public key. Windows clients connect to remote Runners, while embedded Runners preserve Unix file permissions and process-group isolation. See `infra/selfhost/README.md` for self-hosted and three-client configuration details.

## Mobile Distribution

Mobile uses `expo-updates` to fetch JS and asset updates from EAS Update matching platform, release channel, and native fingerprint. Any change to native dependencies, build config, iOS approval delegate code, or baked control-plane origin requires a matching native build. Cold launches check for updates in the background and boot offline from cached or embedded bundles. See [Mobile README](../apps/mobile/README.md#ota-updates) for channels and release steps.
