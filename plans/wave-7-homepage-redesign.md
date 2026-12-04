# Wave 7 Plan: Dual Homepage Redesign — Public Landing Page (`/`) & In-App Workbench Home (`/console`)

> **Execution Order**:
>
> - **Phase 1 (Public Web Homepage `/`)**: Can execute immediately and independently (zero backend, database, or Runner protocol dependencies).
> - **Phase 2 (In-App Workbench Home `/console`)**: Executes as the UI entry surface inside [M28: Split-Pane Workbench Cockpit & Local-First Dual-Mode Runtime](m28-workbench-split-panes-local-first.md).
>
> **Prerequisites**: Read [AGENTS.md](../AGENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [DESIGN.md](../DESIGN.md), [.oxlintrc.json](../.oxlintrc.json), and [Wave 7: Local-First Agent IDE Evolution](wave-7-agent-ide-roadmap.md) before starting.
>
> **Architecture, Design & Bundle Guardrails**:
>
> - **Visual Identity**: Preserve and amplify Kipivo's incumbent **Airy Precision** visual language from [DESIGN.md](../DESIGN.md)—warm paper (`#faf9f7`), crisp white cards (`#ffffff`), quiet warm sidebar, charcoal ink (`#211b18`), terracotta accent (`#a52f15`), Geist/Inter + monospace evidence typography, and charcoal dark mode (`data-theme="dark"`, `#0e0d0d`). Do **not** pivot into generic dark-neon AI tool tropes.
> - **Public Bundle Isolation**: `apps/web/src/features/marketing/**` and public routes (`index.tsx`, `(marketing)`, `(docs)`, `(auth)`) must **never** import `@kipivo/blocks`, `@kipivo/chat`, `@kipivo/diff`, `@kipivo/workbench`, or `@kipivo/client` (strictly enforced by [.oxlintrc.json](../.oxlintrc.json)). All interactive demos on `/` must be lightweight, self-contained React components using only `@kipivo/ui` and `@kipivo/i18n`.
> - **Bilingual First**: All user-facing copy on both surfaces must live in `@kipivo/i18n` (`en` and `zh` catalogs compiled via Paraglide). Never hardcode untranslated copy in JSX.
> - **Honest Capability Labeling**: While aligning narrative copy to Wave 7's Local-First Agent IDE + Team Control Plane positioning, clearly tag unshipped `M28–M32` preview highlights with a restrained `Wave 7 Preview` indicator rather than misrepresenting unimplemented capabilities as GA.
> - **Primitives & Accessibility**: Reuse `@kipivo/ui` Base UI primitives (raw HTML `<select>` remains prohibited), keep contrast `>= 4.5:1` for body text and `>= 3:1` for large text/focus indicators, honor `prefers-reduced-motion`, and maintain full keyboard navigation.
> - **Quality Gate**: `bun run check` and production Web/Desktop builds must remain 100% green.

---

## 1. Goals

Realign both Kipivo entry surfaces from a cloud ticket-console mental model to a **Local-First Agent IDE that scales seamlessly into a Team Control Plane**:

1. **Surface 1 — Public Marketing Homepage (`apps/web` `/` · Persuade Mode)**: Flip the primary conversion action to **Download Desktop / 1-line install**, replace the static inbox mockup (`PublicProof`) with a 4-scenario interactive split-pane IDE stage (`InteractiveWorkbenchStage`), and tell Kipivo's differentiated **Solo Local-First → Team Control Plane** story.
2. **Surface 2 — In-App Workbench Home (`apps/desktop` & `apps/web` `/console` · Operate Mode)**: Eliminate the mandatory sign-in wall and bare `Projects` settings table on Desktop launch, introducing a 3-zone IDE cockpit with four intentional entry states (restoring active split layout, `WorkbenchHomePane` launcher, first-run zero-repo onboarding, and Web cloud mode).

---

## 2. Phase 1 Deliverables — Public Landing Page (`apps/web/src/features/marketing/`)

### 2.1 Hero & Primary CTA Realignment (`public-site.tsx`)

- **Eyebrow**: Compact editorial metadata strip (`Local-First Agent IDE · Tauri + Rust · Apache-2.0`).
- **Display Headline (left-aligned, `<= 2` lines, balanced measure)**:
  - `en`: _"Run parallel coding agents in a local IDE built for teams."_
  - `zh`: _"在本地 IDE 里，并行驾驭你的 Agent 军团。"_
- **Supporting Copy (`<= 48ch`)**: Bring your own Claude Code & Codex subscriptions; launch multi-worktree sessions locally in seconds with zero server setup—then connect team approvals, Slack/Feishu/Discord/Telegram, Cloud Sandboxes, and Mobile without switching tools.
- **CTA Hierarchy**:
  1. **Primary CTA**: OS-aware **Download Desktop** (`macOS` / `Linux` / `Windows`, linking to release downloads) paired with an inline copyable install command pill (`brew install --cask kipivo` / CLI install);
  2. **Secondary CTA**: **Open Web Console** (for signed-in visitors, continues showing **Enter Console →**) and **Docs** link.
- Keep `Cache-Control: no-store` for signed-in `/` responses and preserve existing `/en` / `/zh` SSR SEO metadata (`public-seo.ts`).

### 2.2 Interactive Workbench Stage (`public-workbench-stage.tsx`, replacing `public-proof.tsx`)

Upgrade `PublicProof` from a 2-column approval inbox into a **lightweight, zero-console-dependency 3-pane Airy Precision IDE stage** with 4 clickable interactive scenarios:

1. **Split + Chat ↔ Terminal Toggle (`Cmd+Shift+J`)**: Left worktree list (`Local Repos` + `Team Workspace`, status dots & `:5173` port badge), center structured Agent Chat with a live toggle button switching in-place to a crisp monospace PTY terminal view (demonstrating persistent Rust PTY sessions).
2. **Design Mode Element Grab**: Right split displays a live miniature UI preview; clicking its interactive target button highlights the element, reveals its React Fiber source path (`CheckoutForm.tsx:42`) and computed styles, and attaches the context pill directly into the left composer.
3. **Docked Diff Review & Local Security Boundary**: Split pane showing a file diff with an inline review note, green `base_sha` `.kipivo.toml` check evidence, and `Reject / Keep Branch / Approve Squash / Open PR` actions.
4. **Solo → Team Async Approval**: Same local worktree triggering a sensitive-path rule and surfacing an actionable `Needs you` approval card mirrored to Mobile & Slack/Feishu.

### 2.3 Six-Section Narrative Rhythm (`public-site.tsx`, `public-capabilities.tsx`, `public-commands.tsx`)

1. **Section 1 — Hero + `InteractiveWorkbenchStage`**: Immediate value proposition, Desktop download CTA, and hands-on product proof above/near the fold.
2. **Section 2 — Solo → Team Dual-Mode Contrast Band**: Asymmetric editorial two-column comparison highlighting Kipivo's unique moat:
   - _Start Local in 3 Seconds_ (no account, no Postgres/Redis, lightweight Tauri + Rust, worktree `[setup]`, AI Vault, local `SOUL.md`/`MEMORY.md`);
   - _Scale to Team Without Switching Tools_ (Workspace RBAC, path-scoped & `auto` smart approvals, `transitionRun()` state machine, 4 IM channels, Fly Cloud Sandboxes, Mobile).
3. **Section 3 — Four Asymmetric Feature Strips (5:7 / 7:5 alternating, replacing equal 4-card Bento)**:
   - _Split Anything & Persistent Rust PTY_ (flat `entityId` split dragging, restart-safe PTYs, local usage bar);
   - _Design Mode, Vercel `agent-browser` & Mobile Emulators_ (60 fps local `<iframe>` pick + `@eN` accessibility-tree automation + iOS/Android emulator loop);
   - _Transparent Bots (`SOUL.md` / `MEMORY.md`) & Zero-Deploy SSH_ (human-editable Markdown home + single-binary `kipivod serve` over SSH);
   - _Hard Local Security Boundary_ (clean monospace protocol evidence strip: `run.start` zero-command contract, `base_sha` `.kipivo.toml`, env allowlist, process-group timeout, memory-only `GIT_ASKPASS`).
4. **Section 4 — Multi-Surface Ecosystem Strip**: Dense horizontal index across `Tauri Desktop`, `Web Console`, `iOS & Android`, `Rust CLI`, `Slack / Feishu / Discord / Telegram`, and `Reverse MCP`.
5. **Section 5 — Upgraded `GetKipivo` & 3-Mode `PublicCommands`**:
   - Prioritize Desktop downloads (Homebrew / DMG / AppImage / MSI), followed by Mobile, Web, and Source Code;
   - Expand `PublicCommands` tabs from 2 to 3: `Local Desktop & CLI`, `SSH Remote Host`, and `Self-Host Control Plane`.
6. **Section 6 — Closing CTA & Bilingual Footer**: Warm sidebar rounded panel promoting Desktop download + Cloud sign-up (or direct `/console` entry when signed in), followed by `PublicFooter`.

---

## 3. Phase 2 Deliverables — In-App Workbench Home (`@kipivo/workbench`, `apps/desktop`, `apps/web`)

> Executed alongside [M28](m28-workbench-split-panes-local-first.md) in **Operate Mode**: fixed `rem` scale (`14px` body, `12–13px` labels, `16px` panel headers, `20px` page titles; no fluid `clamp()` display typography), restrained semantic color (terracotta reserved strictly for primary actions, active selection, and focus), and `160–200ms` state-only transitions (static streaming logs/diffs/terminals).

### 3.1 Three-Zone IDE Cockpit Skeleton

- **Left Cockpit Sidebar (`240px` expanded / `56px` collapsed rail; drawer `< 1024px`)**:
  - Top `Cmd+K` global jump trigger (repos, worktrees, open tabs, AI Vault sessions);
  - `Local` section: bound local Git repos and folders with inline worktree rows (branch name, status indicator `idle | running | needs_you | awaiting_review`, changed-file badge, active listening port pill `:5173`);
  - `Cloud Workspaces` section: workspace switcher and Bots/Routines/Activity shortcuts when signed in, or a quiet non-blocking `Connect Cloud / Team` footer link when signed out;
  - Footer strip: `kipivod` health dot, compact local subscription usage meter (`M29`), and Settings trigger.
- **Center Split-Pane Canvas**: Draggable tab groups (`Chat`, `Terminal`, `Diff`, `Files`, `Preview`, `Activity`) restoring previous layouts or showing `WorkbenchHomePane`.
- **Right Dockable Split / Drawer (`>= 1280px` dockable split; `< 1280px` sheet)**: Default host for docked `DiffPane` (with `M17B`/`M17C` inline comments & AI Pre-Review), `FilesPane`, `PreviewPane` (`M30`), and `EmulatorPane` (`M30`).

### 3.2 Four Material Entry States on `/console`

1. **State A — Returning User (Active Session Restoration)**: Immediately restore the persisted split-pane layout, active tabs, unsent drafts, and persistent PTY bindings (`M29`) with zero interstitial welcome screen.
2. **State B — `WorkbenchHomePane` (Zero Open Tabs / New Home Tab)**:
   - Compact top quick-dispatch bar (Repo/Worktree selector + Executor/Profile selector + prompt input with `/` snippets, `+ New Worktree`, `+ Terminal`);
   - Conditional `Needs you` strip (surfaced only when pending approvals, awaiting-review diffs, or failed checks exist; clicking opens the docked `DiffPane` immediately);
   - Two-column "Continue where you left off" list: left column shows recent active worktrees; right column shows `M29` AI Vault local transcripts ready to resume in one click.
3. **State C — First-Run Zero-Repo Onboarding (Desktop Cold Start)**: Three concrete action cards rather than an empty table—① _Open Local Repository or Folder_ (native picker), ② _Resume from Local AI Vault_ (previewing discovered session count when present), ③ _Sign in to Kipivo Cloud_ (optional, skippable).
4. **State D — Web Console Entry**: Reuses the same `@kipivo/workbench` engine and `WorkbenchHomePane`, scoped to authenticated `Cloud Workspaces`, online Runners, and Cloud Sandboxes via `HostProvider` capability presence (zero `if (isDesktop)` branches).

---

## 4. Acceptance Criteria (Definition of Done)

### Phase 1 (Public Landing Page `/`)

1. **Bundle Isolation**: `apps/web/src/features/marketing/**` imports zero `@kipivo/blocks`, `@kipivo/chat`, `@kipivo/diff`, `@kipivo/workbench`, or `@kipivo/client` modules; `.oxlintrc.json` and `bun run check` pass 100%.
2. **Interactive Proof**: All 4 scenarios in `InteractiveWorkbenchStage` work via mouse and keyboard (`tablist`/`tabpanel` semantics) in both light and dark modes (`#faf9f7` / `#0e0d0d`) across `375px`, `768px`, and `1440px` viewports without horizontal overflow.
3. **Bilingual Parity**: Every new/updated string exists in both `en` and `zh` Paraglide catalogs with balanced line wrapping and zero raw keys.
4. **Signed-In Preservation**: Visiting `/` while signed in renders the public homepage cleanly with `Cache-Control: no-store` and direct `/console` navigation.

### Phase 2 (In-App Workbench Home `/console` · Verified with M28)

1. **Zero-Wall Local Boot**: Launching Desktop without an account or backend services enters State C (`First-Run Zero-Repo Onboarding`) or State A (`Restored Split Layout`) directly—never forcing `/sign-in`.
2. **Complete Control States**: Every interactive element in the cockpit sidebar and `WorkbenchHomePane` implements default, hover, focus-visible, active, disabled, skeleton loading, and inline error states with full keyboard access.
3. **Route Continuity**: Existing `/console/workspaces/$workspaceId/{activity,files,routines,runners,integrations,plugins,settings}` deep links and legacy bookmarks continue working seamlessly.
