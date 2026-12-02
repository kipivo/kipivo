# M15: Experience Polish and High-Leverage Extensions (Markdown, Split Diff, External Skill Import, Mobile Smoothness, and CLI Distribution)

> Prerequisites: M0–M14, unified email/password + Web PKCE login, and the Nitro + directory refactor merged into `main` with `bun run check` all green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), and [DESIGN.md](../../DESIGN.md) before starting.
> **Security and scope boundaries**:
>
> - Strictly enforce `.oxlintrc.json` dependency boundaries: `apps/mobile` must not import `@kipivo/ui` or `@kipivo/blocks`.
> - External `SKILL.md` imports must reuse `integrationFetch` from `apps/api/src/integrations/network.ts` (SSRF protection, no 3xx redirects, 64KB hard cap) and **parse only plain Markdown instruction content — never download or execute bundled scripts/hooks**.
> - Markdown rendering must never use `dangerouslySetInnerHTML` with unsanitized HTML; links are restricted to `http:`, `https:`, and `mailto:`, with external links forced to `target="_blank" rel="noopener noreferrer"`.

## 1. Objective

On top of the completed 1.0 foundation, deliver minimal, high-leverage improvements across the 5 daily-use ergonomics and distribution details that matter most.

## 2. Deliverables (Implementation Spec)

### 2.1 Bot Conversation Markdown Rendering (`packages/blocks/src/bots/`)

- Add a lightweight streaming Markdown renderer to `packages/blocks` (`streamdown` or `react-markdown` + `remark-gfm`, pinned to a stable version in root `package.json` `catalog`).
- Wrap `packages/blocks/src/bots/markdown.tsx`:
  - Support headings, ordered/unordered lists, GFM tables (inside a horizontal scroll container to prevent narrow-screen overflow), blockquotes, inline code, and fenced code blocks;
  - Display the language label and a **one-click copy button** in the top-right corner of fenced code blocks (reusing `HostProvider.copyText` with accessible status feedback on copy);
  - Enforce a link protocol allowlist (allowing only `http:` / `https:` / `mailto:`, rejecting `javascript:` / `data:` / `vbscript:`) and escape raw HTML tags as plain text without executing them.
- Replace plain-text rendering of assistant/system messages in `packages/blocks/src/bots/bot-conversation.tsx`.
- Unit tests (`packages/blocks/src/bots/markdown.test.js`): verify GFM table and code-block parsing, blocking of dangerous protocol URLs, and that raw `<script>` / `<img onerror>` are never rendered as executable HTML.

### 2.2 Diff Review Enhancements (`packages/blocks/src/review/`)

- Add to `packages/blocks/src/review/unified-diff.tsx` and `diff-review-pane.tsx`:
  - **Unified / Split** view toggle: enables side-by-side comparison on wide screens (`>= 1024px`) and automatically falls back to Unified on narrow viewports;
  - Per-file header actions for **one-click copy file path** (`HostProvider.copyText`) and **collapse/expand individual file**;
  - Preserve existing `headSha` verification, truncated-diff confirmation modal, 500-line pagination, and `Escape` focus restoration.
- Unit tests: cover the Split line-alignment algorithm (pure add / pure delete / modified hunks) and empty Diff fallback.

### 2.3 One-Click External `SKILL.md` Import (`packages/protocol` + `apps/api` + `packages/blocks`)

- **Protocol contract (`packages/protocol/src/rpc.ts`)**:
  - Add `skills.import`: input `{ workspaceId: id, source: z.string().trim().min(1).max(2000) }`, output `skill`.
  - Add error codes: `skill_source_invalid`, `skill_fetch_failed`, and `skill_too_large` (synced with `packages/i18n/src/errors.ts` and `en.json` / `zh.json`).
- **Control plane implementation (`apps/api/src/bots/` + `apps/api/src/rpc/bots.ts`)**:
  - Support two input formats:
    1. Full HTTPS URL (e.g., `https://raw.githubusercontent.com/<owner>/<repo>/main/SKILL.md`);
    2. Shorthand `owner/repo` or `owner/repo/path/to/SKILL.md` (normalized to `https://raw.githubusercontent.com/<owner>/<repo>/HEAD/...`).
  - Always fetch via `integrationFetch` with a hard response-body cap of `64 * 1024` bytes;
  - Parse optional YAML frontmatter (extracting only `name` and `description` strings) and body, inserting into the current Workspace's `skills` table (verifying `ownedWorkspace` and returning a clear error on duplicate name within the same workspace).
- **Frontend UI (`packages/blocks/src/bots/bot-settings/skills.tsx`)**:
  - Add a collapsible "Import from URL / GitHub" form (following `<details>` / minimal-form principles) that automatically refreshes the current workspace's Skills list after import.
- **Unit tests (`apps/api/test/`)**: use mocked HTTP to cover happy-path import, frontmatter parsing, private/loopback SSRF blocking, `>64KB` rejection, invalid non-`owner/repo` input, and cross-workspace authorization rejection.

### 2.4 Android / Mobile Long-List Smoothness (`apps/mobile`)

- Install `@shopify/flash-list` in `apps/mobile` (stable version compatible with Expo SDK 58 / React Native 0.88).
- Replace the conversation stream in `apps/mobile/src/app/bots/[botId].tsx` and the event list in `apps/mobile/src/app/runs/[runId].tsx` with `FlashList` (configured with clean `keyExtractor` and stable item rendering).
- Audit Android soft keyboard handling (`KeyboardAvoidingView`) and bottom navigation safe-area insets to ensure the composer is never obscured.

### 2.5 Automated Rust CLI Distribution (`.github/workflows/cli-release.yml`)

- Add `.github/workflows/cli-release.yml` (triggered on `push.tags: ["cli-v*"]` and `workflow_dispatch`):
  - Matrix-build release/static `kipivo` binaries for four targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-unknown-linux-gnu`, and `aarch64-unknown-linux-gnu`;
  - Package `.tar.gz` archives and generate `SHA256SUMS.txt` uploaded to the GitHub Release;
  - Provide a minimal install script at `scripts/install-cli.sh` (verifying platform and SHA256 before installing to `~/.local/bin/kipivo`) and add a one-line install instruction to root `README.md`.

## 3. Acceptance Criteria

1. `bun run check` is all green (including Markdown security unit tests, Split Diff unit tests, and external `SKILL.md` import + SSRF unit tests).
2. `bunx turbo run typecheck build` is all green (including `apps/web` Nitro build verification tests).
3. `bun run test:e2e` (Playwright golden paths) is all green.
4. `apps/mobile`: `bun --filter @kipivo/mobile typecheck`, `npx expo-doctor`, and `EXPO_PUBLIC_API_URL=https://next.kipivo.com npx expo export --platform android` all pass.
5. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
