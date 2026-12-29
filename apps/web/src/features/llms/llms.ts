const repoBase = "https://github.com/kipivo/kipivo/blob/canary";

function markdownResponse(request: Request, body: string): Response {
  const headers = new Headers({
    "content-type": "text/markdown; charset=utf-8",
    "cache-control": "public, max-age=300",
    "x-content-type-options": "nosniff",
  });
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

export function renderLlmsTxt(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return [
    "# Kipivo",
    "",
    "> Local-first coding workspace pairing a native Go/MyGo desktop application (macOS and Windows) and a standalone Rust CLI for all three platforms with an optional account, synced preferences, and OpenAPI/oRPC backend.",
    "",
    "Kipivo runs coding agents under explicit local control. Chats start read-only, file edits and one-off patches require native host confirmation, and model traffic goes directly from the user's machine to the configured provider.",
    "",
    "## Product & Web Portal",
    "",
    `- [Overview](${base}/): Public product overview, local permission boundaries, and interactive workflow walkthrough.`,
    `- [Full LLM Reference](${base}/llms-full.txt): Complete plain-Markdown reference covering desktop architecture, security boundaries, local agent adapters, synced preferences, and API routes.`,
    `- [Account Sign-In](${base}/login): Optional email/password, magic-link, GitHub, and Google sign-in.`,
    `- [Desktop Device Authorization](${base}/device): Approve an 8-character device code issued by Kipivo Desktop.`,
    `- [Account Console](${base}/console): Manage profile, synced preferences, password, connected sign-in methods, active sessions, and account deletion.`,
    "",
    "## API & OpenAPI",
    "",
    `- [OpenAPI 3.1 Specification](${base}/api/openapi.json): Machine-readable OpenAPI 3.1.0 schema generated from the oRPC v2 contract.`,
    `- [REST API Base](${base}/api/v1): OpenAPI-compliant REST endpoints for auth capabilities, viewer profile, synced user preferences, session revocation, account management, and relay tickets.`,
    `- [Services & keys](${base}/console?section=services): Manage your account's DeepSeek web search key when enabled.`,
    `- [Readiness](${base}/api/ready): Check API access to the required database tables.`,
    `- [Capabilities](${base}/api/capabilities): Check available sign-in methods, email delivery, relay and web search.`,
    `- [Health Check](${base}/api/health): Liveness check returning JSON status.`,
    "",
    "## Documentation & Platforms",
    "",
    `- [Standalone Linux CLI](${repoBase}/docs/cli.md#run-on-linux): Linux is CLI-only; desktop builds target macOS (arm64/x64) and Windows x64.`,
    `- [Source Repository](https://github.com/kipivo/kipivo): Architecture guides, workspace conventions, and verification suites.`,
    "",
    "## Optional",
    "",
    "- The Go host and MyGo WebView run on macOS and Windows. One bundled Rust executable, `kipivo-core`, handles built-in model turns, project reads and Git analysis.",
    "- Built-in connections support OpenAI Chat Completions, OpenAI Responses, Anthropic Messages and Google Gemini. Codex CLI, Pi CLI and ACP v1 are separate local programs.",
    "",
  ].join("\n");
}

export function renderLlmsFullTxt(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return [
    "# Kipivo — Full Reference for LLMs",
    "",
    "> Local-first coding workspace combining a Go/MyGo desktop application (macOS and Windows), a standalone Rust CLI for all three platforms, and optional web/API/relay cloud services.",
    "",
    "## 1. Platform Support",
    "",
    "- **macOS (Apple silicon and Intel)** runs the MyGo desktop app with `kipivo-core` and supports the standalone Rust CLI.",
    "- **Windows x64**: Portable Kipivo desktop app (WebView2 + ConPTY supporting `cmd.exe`, Windows PowerShell, and PowerShell 7).",
    `- **Linux**: CLI-only via the standalone [Kipivo CLI](${repoBase}/docs/cli.md#run-on-linux). Linux deployments remain supported for the web, API, and relay services.`,
    "",
    "## 2. Desktop Architecture & Security Boundaries",
    "",
    "- **Go Host (`internal/host`)**: Built with `CGO_ENABLED=0`. Owns workspace revisions, native folder pickers, confirmation dialogs, per-chat read/write/browser grants, device sessions, opt-in local chat history, detached background tasks, up to 4 interactive PTY tabs, working-copy reads, diff previews, one-time patch approvals, and local `settings.json` (`0600`).",
    "- **Window Isolation (`internal/window`)**: Sole package importing the MyGo WebView runtime so the window layer stays replaceable.",
    "- **Rust core** runs as a child process. It provides local Git reads with vendored libgit2, Tree-sitter code inspection and authenticated loopback WebSocket RPC. The WebView talks to Go through generated bindings.",
    "- **Built-in agent** in `crates/agent` streams OpenAI Chat, Responses, Anthropic Messages and Gemini replies. The Go broker grants desktop tools per turn. File changes, web search, task proposals and the isolated browser use callbacks to the host.",
    "- **External Local Agents**: Connects to installed Codex CLI, Pi CLI (RPC), or trusted ACP v1 executables over stdio with native per-action approval.",
    "- **Terminal** commands include `kipivo ask`, `kipivo repl`, `kipivo provider`, `kipivo config`, `kipivo undo` and `kipivo serve`. The CLI uses its own profile and SQLite store.",
    "- **Sensitive-Path Filtering**: Private configuration directories and key files (`.git`, `.env*`, `.ssh`, `.aws`, `.kipivo*`, private keys, etc.) are excluded consistently across Go, Rust, and TypeScript.",
    "",
    "## 3. User Settings & Account Sync",
    "",
    "- **Desktop identity** is selected at first launch. Sign in to sync preferences or use a persistent local profile without registering. Copying saved chats and moving eligible tasks are separate, confirmed actions on this device.",
    "- **Portable Preferences (synced when signed in)**: Language (`system`, `en`, `zh-CN`), theme (`system`, `light`, `dark`), send shortcut (`enter`, `modEnter`), default tool-step expansion, desktop terminal font size (`10–24px`), and custom instructions for the built-in agent (up to 4,000 characters).",
    "- **DeepSeek web search** uses the encrypted account search key when configured. A local profile can use its official DeepSeek model key after the site confirms search is enabled. Direct search is optional, sends queries to DeepSeek and may incur charges.",
    "- **Local profile data** includes model credentials, the default connection, shell choice, executable paths, history and task results. Preference sync excludes these fields. Prompts and requested context go to the selected model provider.",
    "",
    "## 4. Web Routes",
    "",
    `- \`${base}/\` — Public landing page and interactive boundary/workflow preview.`,
    `- \`${base}/login\` — Sign in, create account, magic link, and password reset request.`,
    `- \`${base}/device\` — Browser verification page for 8-character desktop device sign-in codes.`,
    `- \`${base}/console\` — Signed-in account console (profile, synced preferences, password, connected OAuth accounts, active device/browser sessions, and account deletion).`,
    `- \`${base}/reset-password\` — Token-verified password reset form.`,
    `- \`${base}/llms.txt\` — Concise index following the llms.txt convention.`,
    `- \`${base}/llms-full.txt\` — This full plain-Markdown reference.`,
    "",
    "## 5. HTTP API, oRPC & OpenAPI",
    "",
    `- **OpenAPI 3.1.0 Spec**: \`GET ${base}/api/openapi.json\``,
    `- **Readiness**: \`GET ${base}/api/ready\` returns 503 when the database or required tables are unavailable.`,
    `- **Site and API releases**: \`GET ${base}/version\` and \`GET ${base}/api/version\` return independent opaque identifiers.`,
    `- **Health Check**: \`GET ${base}/api/health\``,
    `- **oRPC RPC Transport**: \`POST ${base}/api/rpc/*\` (cookie-authenticated browser client with origin checks)`,
    `- **oRPC OpenAPI REST Endpoints** (under \`${base}/api/v1\`):`,
    "  - `GET /capabilities` — Public service availability.",
    "  - `GET /credentials`, `POST /credentials`, `DELETE /credentials` — Read metadata, save a key or remove it for the current account.",
    "  - `GET /auth/capabilities` — Configured OAuth providers and email capability.",
    "  - `GET /me` — Current authenticated viewer or `null`.",
    "  - `GET /preferences`, `PATCH /preferences`, `POST /preferences/reset` — Read, update, or reset synced user preferences.",
    "  - `GET /sessions`, `DELETE /sessions/{sessionId}`, `POST /sessions/revoke-others` — Inspect and revoke active sessions.",
    "  - `POST /account/password`, `POST /account/delete` — Set password for OAuth accounts or permanently delete the account.",
    "  - `POST /relay/tickets` — Issue a short-lived HMAC-signed WebSocket relay ticket.",
    `- **Desktop Bearer Routes**: \`POST /api/auth/device/code\`, \`POST /api/auth/device/token\`, \`GET /api/auth/get-session\`, \`POST /api/auth/sign-out\`, and \`GET|POST /api/desktop/preferences\` (scoped to desktop origins with cookie-free \`desktop_\` bearer tokens).`,
    "  - Account web search uses `POST /api/desktop/web-search` and `GET|POST|DELETE /api/desktop/web-search/credential` with a desktop session.",
    "",
  ].join("\n");
}

export function serveLlmsTxt(request: Request): Response {
  return markdownResponse(request, renderLlmsTxt(new URL(request.url).origin));
}

export function serveLlmsFullTxt(request: Request): Response {
  return markdownResponse(request, renderLlmsFullTxt(new URL(request.url).origin));
}

export function redirectToLlmsTxt(request: Request): Response {
  const target = new URL("/llms.txt", request.url);
  return new Response(null, {
    status: 308,
    headers: {
      location: target.pathname,
      "cache-control": "public, max-age=300",
    },
  });
}
