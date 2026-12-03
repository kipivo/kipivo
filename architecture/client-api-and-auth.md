# Client API and Authentication

[Architecture Overview](../ARCHITECTURE.md)

## Communication Channels

### Client–Control Plane Reads and Writes

Business reads and writes go through oRPC at `/rpc`. Run events are read incrementally via `listEvents({ runId, afterSeq })`.

Voice transcription exposes capability status for the current session and workspace at `GET /api/transcribe`; `POST /api/transcribe` reuses session auth and upload rate limits. Temporary audio is capped at 10 MiB and filtered by a MIME allowlist. The control plane decodes bounded PCM samples in a local FFmpeg subprocess with network protocols disabled, verifies actual duration does not exceed 120 seconds, and forwards to the configured OpenAI-compatible transcription adapter through standard outbound HTTPS validation (`KIPIVO_TRANSCRIPTION_API_KEY`, `KIPIVO_TRANSCRIPTION_URL`, `KIPIVO_TRANSCRIPTION_MODEL`, or valid workspace BYOK config). Temporary audio is deleted immediately after completion. Mobile hides recording when disabled and fills transcribed text into the draft for explicit user confirmation.

### Real-Time Invalidation Signals

After committing database transactions, the control plane broadcasts content-free invalidation signals on `workspace:<id>` or `run:<id>` via Redis Pub/Sub. High-frequency run signals coalesce into 250 ms windows; terminal transitions flush immediately. SSE shares Cookie/Bearer auth with `/rpc` and validates every requested topic individually.

`client` consumes SSE via host-injected `fetch`. Run signals append events from the last cursor; other signals invalidate matching queries. Active queries refresh automatically on reconnect or returning to foreground.

## Authentication and Local Credentials

### Browser Sign-In

Web authentication pages live in the pathless `src/routes/(auth)/` route group with a shared layout: `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/two-factor`, `/desktop-sign-in`, `/mobile-sign-in`, and `/oauth/consent`. Sign-in, sign-up, and second-factor flows preserve validated `returnTo`, `invite`, and `backup` parameters and resume the flow after authentication. Auth routes set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Password reset emails link to `/reset-password`. Registration and email policies are controlled by the control plane.

- Web uses Better Auth email/password and cookie sessions, plus GitHub OAuth when configured. Passwords require at least 12 characters. `KIPIVO_ALLOW_SIGNUP=0` or `false` disables email sign-up, and `KIPIVO_ALLOWED_EMAILS` configures a case-insensitive allowlist; existing accounts can still sign in. Dev Login is restricted to non-production environments. `GET /api/auth/providers` exposes enabled methods for the sign-in screen.
- For accounts with 2FA enabled, email/password or GitHub OAuth produces only a short-lived second-factor challenge. The server issues a full session only after verifying Kipivo TOTP or atomically consuming a recovery code. Desktop/Mobile PKCE approval and CLI Device Flow confirmation both require a full session. Passkey sign-in requires `userVerification: "required"`, verifying both WebAuthn signature and the UV flag before issuing a full session directly.
- Disabling 2FA or calling `account.delete` on a 2FA-enabled account requires either current password + TOTP/one-time recovery code, or a fresh Passkey UV re-verification bound to the account, session, and specific action (short-lived and single-use). Recovery codes are encrypted at rest and consumed once.

### Desktop and Mobile Authorization

- Desktop and Mobile each generate `code_verifier`, `code_challenge`, and `state`, opening `/desktop-sign-in` or `/mobile-sign-in` on the same origin in the system browser. After sign-in and approval, the API stores the hashed code bound to client type and challenge in Better Auth's `verification` table (60 s TTL). Callbacks (`kipivo://auth/callback` and `kipivo-mobile://auth/callback`) carry only one-time `code` and `state`. After verifying `state`, clients exchange `code` and `code_verifier` at `/api/desktop/exchange` or `/api/mobile/exchange`. The API atomically consumes the code; Desktop stores the Bearer session in the OS keychain and Mobile stores it in `expo-secure-store` partitioned by control-plane origin.

The Desktop client uses its build-time configured control-plane origin (`KIPIVO_DESKTOP_API_URL`, defaulting to `http://127.0.0.1:5173` in local development) and does not expose a runtime API URL override on the sign-in screen; keychain and local Runner credentials are validated against that origin.

### CLI Authorization and Local Configuration

- CLI initiates Device Flow via `kipivo login` without accepting a user-supplied `--api-url` flag (using the configured default control-plane origin). After browser confirmation, the API registers the runner and issues `runner_token` for the daemon and `kipivo link`. Desktop can also issue credentials for its embedded daemon via `runners.register`.
- `kipivo auth login` uses a dedicated Device Flow client (likewise disallowing `--api-url` overrides on login). After an authenticated browser confirms the request purpose, `/api/auth/device/token` issues a standard Better Auth user session stored only in `user-session.json` with mode `0600` (revocable from Account Security or `kipivo auth logout`). Runner credentials stay in `credentials`. The two device code types are locked to their respective exchange endpoints, and the two credential types stay separated between user RPC/SSE and runner-only endpoints. Logs and diagnostics never emit plaintext credentials, and the executor environment allowlist excludes user session tokens.
- The CLI reuses user RPCs for `workspaces`, `tasks`, `runs`, `listEvents`, `approvals`, `bots`, and `messages`, obeying workspace permissions, review SHAs, truncation guards, and structured approvals. Run following combines SSE invalidation with cursor-based RPC reads and falls back to periodic polling on disconnect. Workspace selection resolves in order: CLI flags, env vars, current repository binding, and local default.
- Runner tokens can self-revoke via `POST /api/runner/logout`. `binding.unlink` removes only the current runner's project binding and refuses if active dispatches or runs remain. CLI mutations acquire a local lock protecting credentials, bindings, and worktrees, with explicit offline unbind support. Runners still resolve paths from local bindings and verify Git remotes.
- The local CLI supports directory scanning/preview, check-config scaffolding with explicit local dry-run, shell completions, and `launchd` / `systemd` user services. Worktree cleanup is guarded by the local instance lock, persisted run state, and Git worktree metadata, preserving active and awaiting-review worktrees.

## Public Abuse Protection and Account Data

The control plane enforces Redis atomic rate limits on auth writes, uploads, and business writes shared per database. By default rate limiting keys on the direct peer address, with trusted reverse-proxy forwarding configurable per deployment. PostgreSQL is the source of truth for sessions and verification codes, trimming oldest sessions when an account exceeds session caps. Account deletion transactionally removes personal workspace graphs and auth records while enqueueing attachment keys for deletion, disconnecting runners and cleaning storage after commit; background storage maintenance retries failed object deletes. Optional mail adapters send Better Auth password reset emails only.
