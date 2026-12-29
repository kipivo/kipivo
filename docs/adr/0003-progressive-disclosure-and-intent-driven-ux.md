# ADR-0003: Progressive disclosure and intent-driven UX over unchanged security boundaries

- **Status**: Partially Implemented
- **Date**: 2026-12-26
- **Owners**: Desktop UI (`apps/desktop/src`), Shared UI (`packages/ui`), Desktop Host (`internal/host`)

## Context

Kipivo's runtime architecture was built around explicit security and protocol boundaries: four distinct LLM wire protocols, explicit `contextWindow` budgets, per-chat read-only vs write grants, one-time unified diff proposals, and `libgit2` porcelain status inspection.

Auditing the desktop onboarding and daily workflow from a non-infrastructure user's perspective ("foolproof / zero-friction usage") revealed that internal engineering mechanics were directly exposed as primary UI controls:

1. **Protocol-first model setup**: [`settings-models.tsx`](../../apps/desktop/src/features/settings/settings-models.tsx) requires users to know raw model IDs, exact API base URLs (including `/v1` vs `/v1beta` conventions), wire protocol names (`Chat Completions` vs `Responses`), and token window numbers before sending a first message.
2. **Fragmented edit permissions**: [`composer.tsx`](../../apps/desktop/src/features/workbench/composer.tsx) splits file modification across three separate mental models—a `Read-only` status button, an icon-only `Request a patch` toggle, and an `Allow file edits` switch inside [`settings-access.tsx`](../../apps/desktop/src/features/settings/settings-access.tsx). Users asking the assistant to modify files in default mode hit silent read-only refusals unless they already know which mode to arm.
3. **Developer jargon on primary surfaces**: [`changes.tsx`](../../apps/desktop/src/features/workbench/changes.tsx) exposes raw Git status codes (`MM`, `??`, `D?`), `HEAD` terminology, raw unified diff editing as a primary button, and a hard `GIT_UNAVAILABLE` failure when the user opens an ordinary non-Git folder.

## Decision

Adopt a **Progressive Disclosure & Intent-Driven UX** architecture across `apps/desktop/src`: **default surfaces express user intent in plain language, while protocol, Git, and process plumbing fold into secondary or opt-in views—without relaxing any Go/Rust/Agent security invariant.**

### 1. One-click provider presets with collapsed protocol plumbing

- Lead model configuration with **Provider Preset Cards** (`Anthropic`, `OpenAI`, `Google Gemini`, `DeepSeek`, `OpenRouter`, and keyless local `Ollama`) plus a `Custom` option.
- Selecting a preset populates `baseUrl`, `api`, `contextWindow`, and curated model chips automatically so standard setup requires only **choosing a preset and pasting one API key** (or one click for local `Ollama`).
- Move manual `Base URL`, `API Protocol`, `Context Window`, `Reasoning Effort`, and `Fallback Connections` (`fallbackIds`) into a collapsible **Advanced** disclosure section (auto-expanded only when `Custom` is chosen or non-default values are active).
- Offer **Local tools** next to **Connect a model** in first-run onboarding. The panel automatically detects Codex CLI, Pi CLI and known ACP adapters. A switch makes an installed program available. Keep manual selection under **Custom executable paths** and require native approval before the first prompt.

### 2. Three intent-based collaboration modes in the composer

Replace the separate `Read-only` button + icon-only `Request a patch` toggle with a single **Collaboration Mode** selector in the composer toolbar that maps 1:1 onto existing host primitives:

| User-facing mode           | Plain-language intent                               | Underlying host & worker contract                                                                 |
| -------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Ask** (`仅问答`)         | Explore, explain, and answer without changing files | `allowWrite = false`, `patch = false`                                                             |
| **Review** (`改前确认`)    | Propose file changes for one-click visual approval  | `allowWrite = false`, `patch = true`; commits only through Go's stamp-verified `Host.Decide`      |
| **Auto-edit** (`自动修改`) | Edit project files directly during the turn         | Invokes `Host.Grant("write", true)` (triggering Go's native OS folder confirmation once per chat) |

- Revoking write access (switching back to **Ask** or **Review**, or starting a new chat) continues to drop the write grant and restart the worker cleanly via `Host.Grant` / `Host.Chat`.

### 3. Plain-language change review and graceful non-Git degradation

- Replace raw porcelain codes (`??`, `M`, `D`, `A`) on primary file rows with human-readable semantic badges (`Added`, `Modified`, `Deleted`, `Renamed`), keeping technical details in tooltips or secondary metadata.
- Label comparison views by user meaning (`Changes`, `Original`, `Updated`) and prioritize the primary **Apply** / **Reject** decision; move raw unified-diff text editing (`Edit patch`) behind a secondary disclosure action.
- When a user opens a plain folder without `.git`, degrade the Changes panel gracefully with a calm explanation ("Version tracking is available when this folder uses Git") instead of an error banner, while keeping **Review** (one-time patch preview & apply) and **Auto-edit** fully functional.

### 4. Silent-by-default safety and resilience with subtle trust signals

- Outbound secret masking ([ADR-0001](./0001-in-process-agent-resilience-and-secret-masking.md)), context compaction, output paging, and fallback switching operate automatically with **zero user configuration required**.
- Present context usage primarily as a visual capacity gauge (`18%`) rather than raw token arithmetic, and surface a subtle protection indicator only when inline secrets were actively masked in the session.
- Keep power-user capabilities (`ACP` custom binaries, custom shell selection, fallback chains, custom system instructions) accessible in dedicated settings sections without crowding the first-run path.

### 5. Start with a file or a task

An ordinary folder opens on **Files** with recently modified items. Search by name or contents, choose lines or CSV records, and add them to the active draft. Wide windows keep chat and preview side by side. The narrow drawer preserves the selection when closed. Explicit submission, manual save approval and assistant permissions are separate decisions.

The keyboard search also reaches messages, tasks and individual settings. Independent copies appear with their project and lead back to review. Empty task and routine lists offer editable examples, and the inbox groups results by the action they need. See [the native document workflow](../../apps/desktop/files_e2e_test.go) and [the host boundaries](../desktop/architecture.md#files-and-chat-references).

## Explicit Non-Goals

- **No weakening of host enforcement**: The UI must never auto-grant write or browser permissions without Go's native confirmation dialog, never store API keys in browser storage, and never bypass `Host.Decide` stamp checks.
- **No separate "Beginner Mode" fork**: One coherent interface serves both casual users (via smart defaults and presets) and engineers (via progressive disclosure, keyboard shortcuts, and advanced panels).

## Consequences & Verification

- **Positive**: First-run setup drops from six technical fields to "pick provider + paste key"; users no longer hit dead-end read-only replies when asking for edits; non-Git folders and non-engineer workflows feel first-class while preserving Kipivo's security posture.
- **Trade-off**: Preset model suggestions require lightweight periodic maintenance alongside major vendor releases (mitigated by always allowing free-form model ID input).
- **Verification**:
  - Maintain parity between [English](../../locales/en/) and [Simplified Chinese](../../locales/zh-CN/) for shared labels, desktop messages and native prompts. Follow the [translation guide](../../locales/README.md) for placeholders and checks.
  - Cover preset population, 3-mode transitions (`Ask` / `Review` / `Auto-edit`), narrow-viewport layout (`660×520`), and keyboard navigation in Vitest component tests and [`apps/desktop/desktop_e2e_test.go`](../../apps/desktop/desktop_e2e_test.go) / [`apps/desktop/workbench_e2e_test.go`](../../apps/desktop/workbench_e2e_test.go).
