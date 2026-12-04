# Data Model and Storage

[Architecture Overview](../ARCHITECTURE.md)

## Database Migrations

Use an empty PostgreSQL 17 database for the Drizzle v1 baseline in `packages/db/drizzle`. Set `DATABASE_URL` to the new database and run `bun run db:migrate`. The baseline enables `pg_trgm` before creating the search indexes and installs the append-only audit triggers.

## Data Model

UUID primary keys are generated in application code via `Bun.randomUUIDv7()`, matching Better Auth's ID strategy.

| Table                     | Responsibilities and Key Constraints                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`              | Ownership boundary for business data. First sign-in idempotently creates a personal workspace (at most one per account via partial unique index on `is_personal = true`). Team workspaces have no such limit. `owner_id` tracks the primary owner and background run budget attribution. |
| `workspace_members`       | Unique on `(workspace_id, user_id)`. Roles are `owner`, `maintainer`, or `member`; multiple owners are supported.                                                                                                                                                                        |
| `workspace_invitations`   | Single-use 7-day invitations targeting an email and role; stores only the token digest.                                                                                                                                                                                                  |
| `runners`                 | Execution nodes recording workspace, `kind` (`local` / `sandbox`), advertised executors, concurrency cap, and `last_seen_at`.                                                                                                                                                            |
| `projects`                | Project metadata inside a workspace, recording `kind` (`git` / `directory`) and nullable `repo_url` / `default_branch` (required for `git` projects, `null` for local `directory` projects).                                                                                             |
| `runner_project_bindings` | Unique key `(runner_id, project_id)` controls which projects a runner can execute. Only runners manage their own bindings via `binding.link` / `binding.unlink` using `runner_token`; read-only for users. Stored `local_path` is display-only.                                          |
| `tasks`                   | Project task title, prompt, and `open` / `closed` state; progress derives from the latest run.                                                                                                                                                                                           |
| `runs`                    | Single execution recording task, runner, executor, model, branch, `base_sha`, `head_sha`, status, summary, error code, and timestamps. Rejection chains link via `parent_run_id` and `feedback`. `model` is an opaque string interpreted by the executor adapter.                        |
| `events`                  | Immutable append-only event stream with composite primary key `(run_id, seq)`; retries insert idempotently via `ON CONFLICT DO NOTHING`.                                                                                                                                                 |
| `artifacts`               | Diff patches, check results, raw terminal logs (`raw_log`), visual preview manifests (`visual_preview`), and control-plane pre-reviews (`ai_review`). Inline text cap is 2 MB; overflow truncates and sets `truncated: true`.                                                            |

Better Auth manages users, sessions, OAuth accounts, and short-lived verifications (including Device Flow). `runner_tokens` stores `runner_id`, `token_hash`, `token_prefix`, and `revoked_at`; plaintext is shown once at issuance and tokens can be revoked from the UI. Mobile notifications record user, platform, and token in `push_tokens`.

## Workspace Permissions

All user authorization flows through `apps/api/src/access.ts` by membership role across RPC, SSE, file endpoints, and IM callbacks. `member` can dispatch tasks and submit feedback; `maintainer` manages workspace assets and approvals; `owner` manages membership and workspace policies. Every workspace retains at least one owner. Primary ownership transfers explicitly to another existing owner via `workspaces.transferOwnership` before the primary owner can leave or delete their account when other members remain. Ownership transfers and membership changes write security audit logs; personal BYOK and MCP credentials stay with their original account, and transfers unlink references to the former primary owner's credentials. Account deletion removes personal workspaces and strips user identifiers from team attachments, run inputs, and inline review comments while preserving team data.

## Files and Artifact Storage

File payloads are stored by the API's storage adapter: local disk (overridable via `KIPIVO_STORAGE_DIR`) or S3 via Bun's S3 client (`KIPIVO_STORAGE_BUCKET` and `S3_*` vars), with per-file size caps configurable via `KIPIVO_FILE_MAX_BYTES`. Metadata and workspace ownership live in PostgreSQL. Uploads require workspace authorization and downloads stream through the control plane; storage keys are generated server-side while filenames are display/download hints only. Runners can download only attachments tied to their active run into a run directory outside the Git repository. Check and artifact config are read from `base_sha`: `.kipivo.toml` may declare `artifact = "reports/preview.pdf"`, read from the run's snapshot commit as a regular Git file. Oversized full diffs and large raw logs use the same authorized object storage flow. Each run may upload up to 10 PNG, JPEG, or WebP images (<= 5 MiB each) via `POST /api/runner/runs/:runId/preview-assets` (`kind: preview_asset`, `run_id`, null `artifact_kind`); a single `visual_preview` JSON manifest pairs before/after file IDs verified to belong to that run. Periodic global maintenance reaps expired files in batches, deleting metadata only after object deletion succeeds (retrying failures later) and clearing expired file references on preserved run artifacts.

The files library paginates by workspace and kind via `files.list`. `files.delete` locks the row, deletes the object first, and clears attachment, artifact, and visual preview references upon success; storage failures retain metadata and schedule retry through expiration maintenance. Web and Desktop share `/console/workspaces/$workspaceId/files`, and Mobile opens it from Discover.

## Workspace Export

- `GET /api/workspaces/:workspaceId/export` checks workspace ownership via the user session. `kipivo backup export` uses a dedicated same-origin browser approval where the owner confirms each target workspace; the short-lived token digest binds the request, consumes atomically once, and scopes solely to that workspace's streaming export. Runner credentials stay restricted to runner endpoints. On Unix, the CLI writes archives with mode `0600`.
- Workspace archives and Bot templates are constructed from explicit field allowlists, excluding system credentials, ciphertexts, OAuth tokens, runner tokens, and webhook secrets. Free-text fields (conversation Markdown, Memory, Skills, Bot configs, prompts) are scrubbed for recognizable Bearer tokens, API keys, tokens, and PEM private keys, with a reminder for users to safeguard any personal secrets previously typed in free text.

## Query Indexes

- Inbox pages use `(user_id, workspace_id, id)` for cursor pagination. The unread count uses a partial index on the same user and workspace scope with `read_at IS NULL`.
- Runner maintenance scans a partial index on non-null `dispatch_deadline` values to find expired dispatches and checkpoint restores.

## Search, Inbox, and Workspace Preferences

- Search verifies workspace ownership first and filters strictly within workspace boundaries using PostgreSQL `pg_trgm` and `simple` tsvector GIN indexes. Responses contain only bounded plain-text snippets and control-plane-generated internal targets.
- Notifications are stored per user and workspace with unique event keys preventing duplicates, invalidating via workspace SSE after commit. Quiet hours evaluate in the user's chosen IANA time zone, silencing routine pushes while still delivering urgent notifications such as pending approvals.
- Prompt Snippets support personal and workspace scopes. Projects can set default models and approval modes while continuing to enforce hard workspace block rules. Bot pinning and snoozing are owner-managed. Routines reuse `mode` and `ends_at`; quiet mode preserves inspection reports and suppresses notifications only when explicitly unchanged.
