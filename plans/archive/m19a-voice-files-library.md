# M19A: Mobile Voice Dispatch & Standalone Files Library (`/files`)

> **Execution Order**: Wave 3 · #2 (immediately after M18).
> **Prerequisites**: M18 is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security & Boundary Guardrails**:
>
> - Voice uploads have a hard cap of `10 MiB` file size and `120s` duration, protected by M16 Redis rate limiting; discard temporary audio immediately after transcription and never persist raw recordings.
> - `files.delete` must delete the underlying object-storage blob successfully before deleting database metadata (deferring retries to existing garbage collection on failure), and clear dangling table references.
> - Keep `(console)` route files strictly 1-to-1 between Web and Desktop (adding `/console/workspaces/$workspaceId/files` to both); `apps/mobile` must never import `@kipivo/ui` / `@kipivo/blocks`.

## 1. Goals

Deliver one-handed mobile voice dispatch on the go and a cross-platform centralized Files & Artifacts Library (`/files`), officially wiring up the Files Library entry reserved in the Mobile "Discover" tab during M16B.

## 2. Deliverables (Implementation Details)

### 2.1 Mobile Voice Dispatch (`apps/api` + `packages/protocol` + `apps/mobile`)

- **Backend transcription adapter (`apps/api/src/agent/transcription.ts`)**:
  - Define a provider-neutral `TranscriptionAdapter` interface (defaulting to an OpenAI-compatible `/audio/transcriptions` implementation enabled via environment variables or the user's configured BYOK credentials; **when unconfigured, return `transcriptionEnabled: false` in the capability endpoint so clients automatically hide the voice button**);
  - Mount `POST /api/transcribe` in `apps/api/src/control-plane/http.ts`:
    - Require valid user session authentication and apply the M16 upload rate-limit bucket;
    - Enforce an audio MIME allowlist (`audio/m4a`, `audio/mp4`, `audio/webm`, `audio/mpeg`, `audio/wav`) and the `10 MiB` hard size cap;
    - Return `{ text: string, durationMs?: number }`, immediately discarding/cleaning up temporary buffers once the call completes.
- **Mobile recording interaction (Android-first, iOS-compatible)**:
  - Use Expo's official audio recording API (`expo-audio` / stable official package compatible with the current Expo SDK) to add a press-to-record / stop-to-send button in the Bot chat composer (`apps/mobile/src/app/bots/[botId].tsx`) and dispatch form (`apps/mobile/src/app/dispatch.tsx`), including microphone permission prompts, recording timer, and slide-to-cancel;
  - On successful transcription, **populate the text input** so the user can review or edit before sending—never blind-send without preview.

### 2.2 Standalone Files & Artifacts Library (`packages/protocol` + `apps/api` + `packages/client` + `packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`)

- **oRPC contracts & implementation (`packages/protocol/src/rpc.ts` + `apps/api/src/storage/`)**:
  - `files.list({ workspaceId, kind?: 'attachment' | 'artifact_blob' | 'preview_asset', cursor?, limit? })` → paginated file metadata (`id`, `filename`, `mimeType`, `sizeBytes`, `sha256`, `kind`, `runId`, `createdAt`, `expiresAt`), strictly authorized via `ownedWorkspace`;
  - `files.delete({ workspaceId, fileId })` → verify ownership, delete the object from storage (local directory or S3) first, then delete the `files` row and clean up dangling references (such as `artifacts.fileId`, `tasks.fileIds`, and `messages.fileIds`).
- **Frontend routes & views**:
  - 1-to-1 routes on Web (`apps/web/src/routes/(console)/console/workspaces/$workspaceId/files.tsx`) and Desktop (`apps/desktop/src/routes/(console)/console/workspaces/$workspaceId/files.tsx`), adding a `Files` entry in the left Sidebar;
  - Business view in `packages/blocks/src/console/files.tsx`: filter by `kind`, image thumbnail preview (via existing authenticated download endpoint), size & SHA-256 display, download, and double-confirmed delete;
  - Mobile officially mounts the "Files Library" card entry in `(tabs)/discover.tsx` and adds the standalone list/preview screen `apps/mobile/src/app/files.tsx`.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - `POST /api/transcribe` (mock upstream HTTP), `400/413` on payloads exceeding `10 MiB` or invalid MIME types, and clear error when transcription is unconfigured;
   - `files.list` filtering by `kind`, cursor pagination, and cross-workspace authorization rejection;
   - `files.delete` deleting storage objects before database rows, and preserving metadata when object deletion fails.
2. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are completely green.
3. `apps/mobile`: `bun --filter @kipivo/mobile typecheck`, `npx expo-doctor`, and Android Metro export pass.
4. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
