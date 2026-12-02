# M3: Shared Frontend SDK, i18n, UI (with Tokens), Workbench Blocks, and `apps/ladle`

> Preserved as the historical M3 delivery record. The standalone component lab has since been removed; see [ARCHITECTURE.md](../../ARCHITECTURE.md) for the current application structure.

> Prerequisites: M2 completed with `bun run check` all green. Authoritative upstream specs: [PLAN.md](../../PLAN.md), [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md).
> **Scope boundary**: Strictly enforce the 5-package boundary (`protocol`, `client`, `i18n`, `ui`, `blocks`) with no 6th package; `packages/client` has zero Node/Bun/DOM dependencies; `packages/ui` and `packages/blocks` have zero `if (isDesktop)` hardcoding; `apps/web`, `apps/desktop`, and `apps/mobile` are out of scope for this milestone.

## 1. Objective

Build the cross-platform data access and real-time invalidation layer, internationalization system, Web atomic component library (with cohesive Tailwind v4 `@theme` Design Tokens), core Proof-of-Work workbench business blocks, and the `apps/ladle` component lab completely isolated from production apps.

## 2. Deliverables

### 2.1 `packages/client`

- Strictly platform-agnostic: relies only on host-injected `fetch` and auth configuration; **must not use `EventSource`, Node/Bun APIs, or global `window` / `document` objects** (lifecycle hooks like foreground resume are injected via optional callbacks/adapters).
- oRPC client wrapper (consumes `packages/protocol` contracts with end-to-end type inference).
- Injected-`fetch` SSE invalidation stream client:
  - Parses `text/event-stream`, supporting Cookie or Bearer `Authorization` headers.
  - Automatic reconnect with backoff.
  - Triggers incremental `listEvents({ runId, afterSeq })` append on `run:<id>` invalidation signals; invalidates matching TanStack Query keys on `workspace:<id>` signals; refreshes active queries on reconnect or foreground return.
- TanStack Query hooks: workspace, runners, projects, tasks, runs, events (incremental append), and approve / reject / cancel / retry mutations.
- Unit tests covering fetch-stream SSE parsing, reconnect, and incremental `afterSeq` append logic.

### 2.2 `packages/i18n`

- Base Lingui setup (source-language-only authoring by default) with English (`en`) and Chinese (`zh`) catalog skeletons.
- Centralized mapping from all backend error codes (from `packages/protocol`) to localized user-facing messages (ensuring clear copy for `merge_conflict`, `checkout_dirty`, `not_on_default_branch`, `runner_lost`, etc.).
- Export i18n helpers consumable across all three clients (Web / Desktop / Mobile).

### 2.3 `packages/ui` (Web-only)

- Tailwind v4 configuration maintaining semantic light/dark Design Tokens (`@theme` CSS variables) inside the UI package.
- Core atomic components built in Base UI + shadcn style (Button, Input, Textarea, Badge, Dialog, Tooltip, Tabs, ScrollArea, Select, etc.) with a unified `size` height scale.
- Strictly pure UI atomic layer with no business state or platform checks.

### 2.4 `packages/blocks`

- Define `HostProvider` interface and React Context (injecting platform capabilities: clipboard, external links, notifications, login/logout triggers, local path display actions, etc.); zero `if (isDesktop)` hardcoding.
- Consume the `runs` state transition table from `packages/protocol` to determine action button enabled states.
- Implement 3 core Proof-of-Work business blocks:
  1. `CommandBar`: select project / executor / model and quickly dispatch prompts.
  2. `AgentTimeline`: structured step timeline displaying run status, incremental event stream, elapsed duration, and error code messages.
  3. `DiffReviewPane`:
     - Unified Diff view + `.kipivo.toml` automated check badges.
     - One-click approve (bound to `head_sha`) and reject-with-feedback form.
     - Prominent warning and mandatory confirmation (submitting `confirmTruncated: true`) when the Diff is truncated (`truncated: true`).
     - Clear display of merge failure reasons (`merge_conflict`, `checkout_dirty`, `not_on_default_branch`) with retry after resolution.

### 2.5 `apps/ladle`

- Standalone Ladle workbench depending only on `packages/ui`, `packages/blocks`, `packages/i18n`, and `packages/protocol` (story data sourced from `packages/protocol` fixtures).
- Cover all key states of core blocks: running, awaiting review, truncated Diff pending confirmation, merge failures (conflict / dirty checkout / non-default branch), multi-round rejected runs, and empty states, with language switching (English/Chinese) and light/dark theme switching.

## 3. Acceptance Criteria

1. `apps/ladle` starts and builds cleanly, previewing all core block states (including language and light/dark theme switching).
2. Static checks confirm `packages/client` and `packages/protocol` have no Node/Bun/DOM-specific global dependencies.
3. Zero platform hardcoding in `packages/ui` and `packages/blocks`.
4. `turbo run typecheck build` and `bun run check` are all green.
