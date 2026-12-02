# M12: MCP, External Connectors, and Skills Ecosystem

> Prerequisites: M8 (Routines + Memory + IM) merged into `main` with `bun run check` all green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
> **Security and scope boundaries**:
>
> - **Separate Connectors (credentialed external apps) from Skills (pure instruction sets / playbooks)**: connecting an app must not implicitly inject a pile of hidden instructions.
> - **The control plane must never execute untrusted third-party plugin code**: do not install third-party hooks, arbitrary local commands, or unreviewed scripts that run inside the control plane.
> - **Account-level configuration + Workspace-level visibility**: user-added MCP servers / Skills default to configurable Workspace visibility (hide the selector when the user only has one workspace); Bot-generated Skills are restricted to their originating Workspace and must never leak private context across users or workspaces.

## 1. Objective

Extend Bots beyond pure code edits so they can collaborate across engineering and everyday team workflows via standard **MCP (Model Context Protocol)**, controlled external connectors (e.g., GitHub / Linear / Notion / Search), and reusable Skills.

## 2. Deliverables

### 2.1 Data Model and Backend Orchestration (`packages/protocol` + `apps/api`)

- Add business tables (application-layer UUIDv7, migrations generated via Drizzle `db:generate`):
  - `mcp_servers`: `id, owner_id, name, transport ('streamable_http' | 'sse'), endpoint_url, encrypted_headers?, availability ('all_workspaces' | 'selected'), created_at`
  - `connections`: `id, workspace_id, provider, account_label, encrypted_credentials, status, created_at`
  - `skill_scopes` / extend M8's `skills` table: distinguish user-level skills (all or selected Workspaces) from Bot-generated skills (locked to a single Workspace), plus per-Bot enablement switches (`bot_capabilities`).
- Expose MCP tools and connector tools uniformly to M7's `BotRuntime` (Pi) inside `apps/api/src/agent/`:
  - Every tool invocation passes through M7's approval policies (`ask / auto / never` + exact `allow / block` lists);
  - Text returned from external web pages, emails, or connectors is tagged as untrusted external input and can never bypass approvals or override system instructions;
  - Enforce SSRF protection on MCP endpoints (block loopback and private internal addresses, except in dev/test mode).

### 2.2 Frontend Management UI (`packages/blocks` + `apps/web` + `apps/desktop`)

- **Integrations / MCP management page**:
  - Keep forms minimal: show only the required connection fields and a concise one-line description by default, tucking advanced parameters inside a single collapsible Advanced section;
  - Support connectivity testing, inspecting exposed tools, and toggling per-Bot enablement.
- **Skills management page**: create, edit, and delete Skills and manage Workspace visibility.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover: MCP tool discovery and invocation (mocked HTTP), SSRF blocking for private/internal addresses, cross-Workspace and cross-user visibility isolation, and tool calls triggering `ask` approvals and `block` rejections.
2. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
