# M11: File Attachments, Large Artifact Object Storage, and Secure Runner Downloads

> Prerequisites: M7 (Continuous Bot Conversations) merged into `main` with `bun run check` all green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
> **Security boundaries**:
>
> - Strictly enforce `workspace_id` authorization isolation on `files`; cross-workspace access must always be rejected.
> - `run.start` must never carry local paths, download credentials, or environment variables — only `attachment_ids: id[]`; the runner must stream attachments from a controlled control-plane endpoint using its existing `runner_token`.
> - Attachments downloaded by the runner may only be written to `~/.kipivo/runs/<run_id>/attachments/` (outside the user's Git repository), with mandatory filename sanitization against path traversal, per-file and total size limits, and automatic cleanup along with the run directory on terminal states.
> - Keep `StorageAdapter` cohesive inside `apps/api/src/storage/`; do not split out a micro-package.

## 1. Objective

Deliver cross-platform (Web / Desktop / Mobile / IM) file upload, preview, download, and large-artifact object storage so Bot conversations and task dispatches can accept screenshots, design mockups, logs, and PDFs as inputs while allowing Bots to output non-code deliverables (preview screenshots, reports, and oversized complete Diffs).

## 2. Deliverables

### 2.1 Storage Abstraction and Data Model (`packages/protocol` + `apps/api`)

- Add `files` table (application-layer UUIDv7, migration generated via Drizzle `db:generate`):
  - `id, workspace_id, uploader_id, filename, mime_type, size_bytes, sha256, storage_key, kind ('attachment' | 'artifact_blob'), expires_at?, created_at`
- Add association fields:
  - Support linking `file_ids` on `tasks` / `messages` (or a `message_attachments` join table);
  - Add optional `file_id` on `artifacts` (when a Diff or non-text artifact exceeds the DB inline cap or is a binary image/PDF, store the full content in object storage and keep metadata + preview summary in DB).
- Implement a provider-neutral `StorageAdapter` interface in `apps/api/src/storage/`:
  - **LocalFsAdapter**: default controlled local directory for local development and single-node self-hosting (zero external dependencies);
  - **S3Adapter**: production integration for S3 / Cloudflare R2 / MinIO (supporting presigned URLs or controlled streaming proxy).
- Authenticated upload / download endpoints:
  - Enforce MIME allowlist and file-size caps (e.g., configurable 25MB per file);
  - Always set `Content-Disposition`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store` on download responses to prevent uploaded HTML/SVG from triggering same-origin XSS.

### 2.2 Runner Protocol and Secure Attachment Download (`packages/protocol` + `crates/runner`)

- Extend the Runner WS protocol (updating `packages/protocol/fixtures/ws-messages.json` and TS/Rust bidirectional tests in lockstep):
  - Add optional `attachment_ids?: id[]` to `run.start` (strict UUIDv7 list, capped e.g. at 16);
  - Allow `artifact` to return a `file_id` for uploaded large artifacts (preview screenshots, reports, full Diffs).
- `crates/runner`:
  - Before execution, stream-download `attachment_ids` via `runner_token` into `~/.kipivo/runs/<run_id>/attachments/`, strictly validating per-file and total byte caps, stripping path separators (blocking `../` traversal), and passing read-only attachment directory metadata to `AgentExecutor`;
  - Remove `attachments/` during terminal-state cleanup.

### 2.3 Three-Client Upload and Preview Experience (`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`)

- Web / Desktop: support drag-and-drop, file picker, and clipboard image paste (`Cmd+V`) in the composer; render image thumbnail previews and file downloads in the message stream and `DiffReviewPane`.
- Mobile: support uploading attachments from photo library / camera and system file picker, with image previews and file summaries in the chat stream and Run detail screen.
- IM channels from M8 and cloud Sandboxes from M9 automatically reuse the same `files` storage and auth pipeline.

## 3. Acceptance Criteria

1. `packages/protocol/fixtures/ws-messages.json` covers `run.start` with `attachment_ids`, and TS (Zod) + Rust (serde) bidirectional tests pass.
2. `apps/api` unit tests cover: file upload/download (`LocalFsAdapter`), rejection of cross-workspace downloads, blocking oversized files and disallowed MIME types, and anti-XSS response headers for SVG/HTML.
3. `crates/runner` unit tests cover: streaming attachment downloads, path-traversal filename sanitization, rejecting oversized payloads, and automatic cleanup on terminal states.
4. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
