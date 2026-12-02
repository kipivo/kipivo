# M16: Public Hardening, Account Self-Service, Public Compliance Pages & Web SSR SEO

> Prerequisites: M15 is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), and `apps/api/src/auth/auth.ts` before starting.
> **Scope Boundaries**:
>
> - All rate limiting, session governance, and optional email delivery capabilities stay cohesive inside `apps/api/src/`; do not split micro-packages and **do not introduce an independent email queue or a generic `background_jobs` table**.
> - Public compliance pages live directly under `apps/web/src/routes/(docs)/`; **do not rebuild a standalone `apps/docs` app**, and strictly uphold the zero `@kipivo/blocks` / `@kipivo/client` import rule on public pages.
> - Do not introduce Passkey, 2FA, Turnstile, team RBAC, or a reverse MCP Server in this phase (scheduled for M18 / M20).

## 1. Goals

Complete the final three security, self-service, and SEO pieces required before public deployment and Mobile app store submission: Redis-backed cross-instance rate limiting and session governance, account self-service (change password / in-app account deletion / optional password reset), and full bilingual (English/Chinese) compliance pages with SSR SEO.

## 2. Deliverables (Implementation Details)

### 2.1 API Rate Limiting, Unified Security Headers & Session Governance (`apps/api` + `packages/protocol`)

- **Switch Better Auth `secondaryStorage` to existing Redis** (`apps/api/src/auth/auth.ts`):
  - Upgrade the current `rateLimit.storage: "memory"` to a `secondaryStorage` backed by the existing `Realtime.redis`, enabling shared auth rate limiting across multiple instances.
- **Control-plane business rate-limiting middleware (`apps/api/src/control-plane/rate-limit.ts`)**:
  - Bucketed rate limiting using atomic Redis `INCR + PEXPIRE` sliding/fixed windows:
    - Auth write endpoints (sign in / sign up / change password / reset password): e.g., `10 req / min / ip`;
    - File uploads (`POST /api/files/*`): e.g., `30 req / min / user`;
    - Standard `/rpc/*` write operations: e.g., `120 req / min / user`.
  - Return HTTP `429` + `Retry-After` + `{ error: "TOO_MANY_REQUESTS" }` when exceeded; allow test environments to raise thresholds or enable verification on demand via configuration.
- **Unified security response headers (`apps/api/src/control-plane/http.ts`)**:
  - Attach `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` to all API responses by default.
- **Per-account active session cap & session management**:
  - New contracts (`packages/protocol/src/rpc.ts`):
    - `account.listSessions` → returns `{ id, createdAt, expiresAt, userAgent, ipAddress, current: boolean }[]` (**strictly never return `token`**);
    - `account.revokeSession({ sessionId })`;
    - `account.revokeOtherSessions({})`.
  - Whenever a new session is created and the account's active sessions exceed the cap (default `10`, configurable), evict the oldest session; log all session revocation actions under `category=security_audit`.

### 2.2 Account Self-Service: Change Password, In-App Account Deletion & Optional Password Reset (`apps/api` + `apps/web` + `apps/desktop` + `apps/mobile`)

- **Change password (`account.changePassword` or Better Auth native `/api/auth/change-password`)**:
  - Verify the current password is correct and the new password is `>= 12` characters; support opting into `revokeOtherSessions: true`.
- **In-app account deletion (mandatory for Google Play / Apple App Store review)**:
  - Add `account.delete`: email/password accounts must verify the current password + explicit confirmation field `confirm: "DELETE"`;
  - Single transaction + post-commit storage cleanup: revoke all `sessions`, revoke and disconnect online `runners`, clean up `push_tokens` / `runner_tokens`, delete associated stored files and user records, and write a redacted `category=security_audit` entry (recording only `user_id`).
  - Expose entry points with clear double-confirmation modals in Web / Desktop Settings and Mobile Settings.
- **Optional lightweight forgot / reset password (`apps/api/src/auth/email.ts`)**:
  - Define a thin `EmailAdapter` interface (defaulting to a Resend HTTPS API implementation enabled when `RESEND_API_KEY` + `KIPIVO_EMAIL_FROM` are configured; **when unconfigured, automatically hide the forgot-password entry point with zero external dependencies**).
  - Add `passwordReset: boolean` to `GET /api/auth/providers`; add `apps/web/src/routes/(auth)/forgot-password.tsx` and `reset-password.tsx` wired into Better Auth's native password reset flow.

### 2.3 Bilingual Public Compliance Pages & Full Web SSR SEO (`apps/web` + `packages/i18n`)

- Add under `apps/web/src/routes/(docs)/`:
  - `$lang_.privacy.tsx` (`/$lang/privacy`, bilingual English/Chinese Privacy Policy)
  - `$lang_.terms.tsx` (`/$lang/terms`, bilingual English/Chinese Terms of Service)
  - Flesh out `$lang_.docs.tsx` into a "3-Minute Quick Start Guide" (Web sign-up → Desktop/CLI `login` & `link` → dispatch first task → Android APK install).
- Complete SSR SEO and sharing metadata:
  - Add `/robots.txt` (disallowing `/workspaces/*`, `/sign-in`, `/desktop-sign-in`, `/mobile-sign-in`, `/forgot-password`, `/reset-password`, `/api/*`) and `/sitemap.xml` (listing all English and Chinese public pages);
  - Add `canonical`, `alternate hreflang` (`en` / `zh` / `x-default`), and `og:title` / `og:description` / `og:image` in public page `<head>`.
- Nitro caching and initial paint experience:
  - In Nitro `routeRules` inside `apps/web/vite.config.ts`, set `Cache-Control: public, max-age=300, stale-while-revalidate=86400` for public pages (`/en`, `/zh`, `/*/docs`, `/*/privacy`, `/*/terms`), while keeping auth pages and the workbench as `no-store`;
  - Perform lightweight SSR session preflight in `(workbench)` routes (based strictly on request cookies, without moving business logic into the Web server) to reduce initial-paint flicker on signed-in refreshes.
- Provide Privacy / Terms links in the footer of the landing page and sign-in pages, ensuring zero `@kipivo/blocks` / `@kipivo/client` imports on public pages.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - Redis rate limiting returning `429` (with `Retry-After`) and window recovery;
   - `account.listSessions` excluding `token`, revoking a single session and all other sessions, and automatic oldest-session eviction above 10 active sessions;
   - Changing password (rejecting wrong current password and short passwords) and deleting account (immediate session invalidation plus cleanup of `push_tokens` / `runner_tokens` and storage objects);
   - Full forgot/reset password flow with an injected mock `EmailAdapter`, and `passwordReset: false` without breaking startup when unconfigured.
2. `apps/web/test/build-output.test.ts` extended to verify `/robots.txt`, `/sitemap.xml`, `/en/privacy`, and `/zh/terms` return `200`, with correct `<html lang>`, `hreflang`, and public page cache headers.
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
4. `apps/mobile`: `bun --filter @kipivo/mobile typecheck`, `npx expo-doctor`, and Android Metro export pass.
5. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
