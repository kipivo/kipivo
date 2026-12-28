# Authentication and device authorization

- For account changes, compare the installed Better Auth version with its [integration guidance](https://github.com/better-auth/skills/blob/main/better-auth/best-practices/SKILL.md), [email and password guidance](https://github.com/better-auth/skills/blob/main/better-auth/emailAndPassword/SKILL.md), and [security guidance](https://github.com/better-auth/skills/blob/main/security/SKILL.md). Use the project's Drizzle migration workflow for schema updates.
- Delegate `/api/auth/*` to Better Auth. Read the session through `@kipivo/auth/server` using the original request headers. Return only the fields the client needs. Forward each renewed or expired session cookie independently.
- For a failed browser POST, compare its origin with `APP_URL`, including the scheme, hostname, and port. Follow the web proxy through to Hono. Keep both the origin check and Better Auth's CSRF protections enabled.
- For per-client rate limits, check the [trusted peers](../../../docs/services/database-and-api.md#client-addresses-and-rate-limits) on both hops. Preserve the connection address for every untrusted sender and keep the `@kipivo/auth/proxy` entry on the server.

For desktop device authorization, trace [device endpoints](../../../apps/api/src/desktop.ts) and the [Go client](../../../internal/host/account_device.go) together. Use the [verification matrix](../../../AGENTS.md#verification) for the disposable login test.

Exercise signed-out access, a valid session, an invalid origin and reuse of a revoked session in the [API integration tests](../../../apps/api/src/app.test.ts). Use disposable credentials and keep cookies and full responses out of test output.
