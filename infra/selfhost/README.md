# Self-host Kipivo

1. Point a DNS name at the Docker host and allow inbound TCP ports 80 and 443.
2. Copy `.env.example` to `.env`. Set `KIPIVO_DOMAIN` to the DNS name. Generate independent secrets with `openssl rand -hex 32` for `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` and `KIPIVO_CREDENTIALS_SECRET`. Use hex for the PostgreSQL password so it can be embedded in the connection URL without escaping. Retain the credentials secret across redeployments so existing integration and provider credentials can be decrypted.
3. Configure email registration. `KIPIVO_ALLOW_SIGNUP` defaults to `1`. Set it to `0` or `false` to stop email sign-ups and keep existing logins working. `KIPIVO_ALLOWED_EMAILS` optionally restricts registration to a comma-separated, case-insensitive list of addresses. Email sign-up requires a password of at least 12 characters. It does not verify mailbox ownership or require SMTP.
4. To enable optional GitHub sign-in, create a GitHub OAuth app for your instance. Set its homepage to `https://<domain>` and its authorization callback to `https://<domain>/api/auth/callback/github`. Put its client ID and secret in `.env`.
5. From the repository root, run `docker compose -f docker-compose.prod.yml config --quiet` and `docker compose -f docker-compose.prod.yml up -d --build --wait`.

Web signs in with a same-origin session cookie. Desktop and Mobile open the same sign-in experience in the system browser at `/desktop-sign-in` and `/mobile-sign-in`. After consent, each app receives a one-time PKCE code and exchanges it for a Bearer session.

Compose runs Drizzle migrations before starting the API. Caddy provisions HTTPS and forwards authentication, RPC, SSE and Runner WebSockets on the same public origin. Open `https://<domain>` in Web or enter it in Desktop's signed-out control plane setting. Set Mobile's `EXPO_PUBLIC_API_URL` to this HTTPS origin when building the app. Install a Runner on a separate trusted machine before dispatching work. The starter stack keeps local file storage and runtime services private behind the proxy.

The PostgreSQL, Redis, file and TLS volumes survive `docker compose down`. Back up PostgreSQL and file storage together and store `.env` secrets separately. Deploy a new version by backing up and rerunning the same Compose command.

`/healthz` checks PostgreSQL and Redis connectivity and `/readyz` also checks the current API schema. Requests return `X-Request-Id`. Audit records use `category=security_audit` and identify only the actor, workspace, run and resource where applicable. View records with `docker compose -f docker-compose.prod.yml logs api`.

On the Runner machine, use `kipivo doctor --json` for a redacted diagnostic report and `kipivo logs --follow` to watch the local daemon log.

## Signed Desktop releases

For a public source repository, Desktop and CLI releases publish directly to the repository's own GitHub Releases using the built-in `github.token` (no separate distribution repo or PAT required). In the repository's Actions settings, set the `KIPIVO_UPDATE_PUBKEY` variable to the public key from `bun run tauri signer generate`, and store its private key and password as the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets. `KIPIVO_DESKTOP_API_URL` is an optional Actions variable for the initial control plane URL. If publishing from a private fork to a separate public distribution repository, also set the `KIPIVO_RELEASE_REPOSITORY` variable (`owner/repository`) and a `KIPIVO_RELEASE_TOKEN` secret with Contents write access on that public repository.

Push the matching `desktop-v<version>` tag or run the **Desktop release** workflow manually after bumping the version. The workflow assembles one draft release with macOS app/DMG, Windows NSIS, and Linux DEB/AppImage bundles and a shared signed-package manifest. Review and publish the draft when all platforms have finished. Tauri downloads the manifest and package over HTTPS and verifies the package against the compiled public key before installing. macOS Gatekeeper notarization and Windows Authenticode signing can be set up separately for a public distribution. Windows Desktop controls remote Runners. The embedded local Runner is available on macOS and Linux.

Account settings manage active sessions, password changes, and account deletion. The default is ten active sessions per account. Set `KIPIVO_MAX_SESSIONS` to change it. Configure both `RESEND_API_KEY` and `KIPIVO_EMAIL_FROM` with a verified sender to enable password resets. Compose configures the public SEO origin and the private API target from the chosen domain and service names.
