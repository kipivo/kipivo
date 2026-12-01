# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately using **GitHub Security Advisories** (`Security` -> `Report a vulnerability` on this repository). Include:

- A clear description of the vulnerability and its potential impact
- Reproduction steps or a minimal proof of concept
- Affected components (Control Plane API, Web, Desktop, Mobile, Runner/CLI, or self-host config)

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.

## Security Model & Trust Boundaries

Kipivo is designed around strict isolation between the control plane and trusted local developer machines. Key invariants documented in [ARCHITECTURE.md](ARCHITECTURE.md):

- **Zero server-supplied executable fields**: `run.start` and other server-to-runner messages never carry arbitrary shell commands, environment variables, or local filesystem paths.
- **Immutable check configuration**: Check commands are read from `.kipivo.toml` at `base_sha` inside the local repository, never from untrusted task prompts or remote payloads.
- **Isolated local execution**: Local runs execute in dedicated git worktrees under `~/.kipivo/worktrees/`, validate repository remote identity against `projects.repo_url`, apply per-run and per-check process-group timeouts, and filter executor environment variables with an allowlist (never passing `runner_token`).
- **Private storage & SSRF protection**: Uploaded files and artifacts stay in private storage served through authenticated endpoints with `X-Content-Type-Options: nosniff`, `Content-Disposition`, and sandbox headers. Outbound webhook, MCP, skill import, and issue-sync fetches block private/loopback networks and unsafe redirects.
- **Credential protection**: User BYOK, MCP, channel, and webhook secrets are encrypted at rest with AES-256-GCM (`KIPIVO_CREDENTIALS_SECRET`) with key rotation support and never returned in plaintext or logged in structured telemetry.
- **Privileged endpoints**: `/metrics` requires a dedicated Bearer token and is blocked (`404`) by production reverse-proxy configs. `/ops` is gated strictly by `KIPIVO_OPS_ADMIN_EMAILS`, logs every write action to `ops_audit_logs`, and never exposes private message bodies, code diffs, or secret plaintext.
