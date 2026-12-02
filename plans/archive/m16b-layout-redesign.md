# M16B: Cross-Platform Console Layout & Information Architecture Redesign (Web/Desktop Left Sidebar + Native Mobile 4-Tab)

> **Execution Order**: Wave 1 · #2 (immediately after M16A).
> **Prerequisites**: M16A is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), and [DESIGN.md](../../DESIGN.md) before starting.
>
> **Scope & Boundary Guardrails**:
>
> - This milestone focuses on **frontend information architecture, navigation, and visual layout redesign** with no database schema changes; only 1 read-only aggregate query RPC (`routines.listWorkspace`) is permitted to support the Mobile Routines tab, without breaking any existing API contracts.
> - Existing Web/Desktop route paths (`/console/workspaces/$workspaceId/...`) remain 100% compatible, and `(console)` route files remain 1-to-1 between Web and Desktop.
> - `packages/blocks` continues to obtain platform capabilities via `HostProvider` (`packages/blocks/src/host.tsx`) (such as macOS Overlay Titlebar top inset on Desktop); **never hardcode `if (isDesktop)` branches**.
> - `apps/mobile` must never import `@kipivo/ui` / `@kipivo/blocks`; use lightweight native icons (`@expo/vector-icons` or minimal inline SVG) with touch targets at least `44pt`.
> - The zero `@kipivo/blocks` / `@kipivo/client` import rule for public pages (`/(marketing)`, `/(docs)`) remains strictly enforced.
> - **Do not wire unimplemented backend entry points**: the standalone "Files Library" entry waits until M19A implements `files.list`; do not place dead/empty placeholders in Mobile Discover in this milestone.

## 1. Goals

Move past the prototype-stage "Web horizontal top tabs + Mobile single-screen stack" before entering real-device Beta testing (`release-beta.md`) and M17+ feature work: upgrade **Web / Desktop** to a modern left-sidebar console, and upgrade **Mobile** to a native 4-Tab information architecture (Tasks / Routines / Discover / Me) with an OLED dark inset-grouped card aesthetic.

## 2. Deliverables (Implementation Details)

### 2.1 Read-Only Aggregate Query Addition (`packages/protocol` + `apps/api` + `packages/client`)

- Add a read-only procedure to the `routines` group in `packages/protocol/src/rpc.ts`:
  - `routines.listWorkspace({ workspaceId })` → returns all non-deleted `routines` under the workspace (including `botName`) plus recent `routine_report` message summaries (reverse chronological, up to 50 items), avoiding N+1 per-bot queries from Mobile `(tabs)/routines.tsx`.
- Implement in `apps/api/src/rpc/bots.ts` with strict `ownedWorkspace` ownership enforcement; expose the corresponding TanStack Query hook in `packages/client` (invalidated via `workspace:<id>` SSE).

### 2.2 Web / Desktop Left-Sidebar Console Redesign (`packages/blocks` + `packages/ui` + `apps/web` + `apps/desktop`)

- **Console shell (`packages/blocks/src/console/layout.tsx`)**:
  - Refactor the existing top horizontal navigation into an **App Shell: fixed collapsible left Sidebar (`240px`, collapsible to `56px` icon rail on wide desktop screens) + main content area**; on narrow screens `< 1024px`, automatically switch to a top-bar hamburger button opening a Drawer that closes on `Escape` and restores focus.
  - **Sidebar section structure**:
    1. **Header**: `Kipivo` brand mark + current Workspace indicator (note: `workspaces.ownerId` currently enforces a single workspace; show the workspace name when single, and automatically render a dropdown switcher when `workspaces.list` returns multiple workspaces to prepare smoothly for M21A multi-workspace support) + quick dispatch / command palette trigger (`Cmd/Ctrl + K`).
    2. **Core Workspace**: `Bots`, `Activity` (pending approvals & feed with pending count badge), `Projects`.
    3. **Devices & Extensions**: `Runners` (with online device count green dot), `Integrations` (MCP / Channels).
    4. **Pinned Footer**: `Settings` + account summary + quick theme toggle + Sign Out.
  - **Desktop Titlebar adaptation**: add optional `sidebarTopInset?: number` to `HostProvider` in `packages/blocks/src/host.tsx` (Desktop macOS passes the traffic-light safe-area height; Web defaults to `0`) with zero platform conditionals.
- **Content area & evidence drawer coordination**:
  - On wide screens (`>= 1280px`), keep "left Sidebar + main thread/list + right Run/Diff Inspector" balanced without horizontal crowding;
  - Keep existing `Alt+M` composer focus, `Cmd+K` command palette, and all golden paths in `tests/e2e/golden.spec.ts` green (if selectors must be updated, strengthen semantic role queries without weakening assertions).

### 2.3 Mobile Native 4-Tab Architecture & Device Picker Pill (`apps/mobile`)

- **Expo Router `(tabs)` group refactor**:
  - Add `apps/mobile/src/app/(tabs)/_layout.tsx`, splitting the former `apps/mobile/src/app/index.tsx` into 4 bottom tabs (detail screens `/bots/[botId]`, `/projects/[projectId]`, `/tasks/[taskId]`, `/runs/[runId]`, `/dispatch`, and `/settings/*` stay pushed on the root `Stack` with the tab bar hidden):
    1. **`(tabs)/tasks.tsx` (Tasks)**:
       - Top-left **Device / Runner switcher pill** (filtering: `All Devices` / `Cloud Computer` / specific local machine); tapping opens a native **Bottom Sheet (`Select Device`)** listing `All Devices`, `Cloud Computer (Sandbox)`, and online/offline local Runners, with a **`Re-check`** button at the bottom (refreshing the `runners` query);
       - Top-right `+` button opening the `/dispatch` modal;
       - Main feed (`FlashList`): pinned "Pending Approval Runs / Approval Cards" at the top, followed by active Bot conversation list (filtered by selected device and showing associated device tags).
    2. **`(tabs)/routines.tsx` (Routines)**:
       - Reuses the top-left device switcher pill and is backed by `routines.listWorkspace`;
       - Top **`Tasks | Results`** segmented control (`SegmentedControl`): `Tasks` shows scheduled Routine definitions and enable/disable toggles across Bots; `Results` shows recent `routine_report` outputs with jump links; centered lightweight empty state when empty.
    3. **`(tabs)/discover.tsx` (Discover)**:
       - Uses **Inset Grouped Cards** to organize existing workspace assets:
         - Card Group 1: `Bot Experts` (`/bots`), `Skills` (Workspace Skills list and external `SKILL.md` import), `Connectors` (MCP & IM status overview);
         - Card Group 2: `Projects` (bound repositories list, tapping navigates to `/projects/[projectId]`);
         - _(Standalone "Files Library" card group is deferred until M19A ships `files.list`.)_
    4. **`(tabs)/me.tsx` (Me)**:
       - Grouped settings screen:
         - **Account & Usage Header Card**: initials avatar + display name/email + usage summary row (surfacing `settings-usage.tsx` data);
         - **`Bots & Devices` group**: `Permissions & Approval Rules` (subtitle showing current rule count), `Manage Your Devices` (subtitle showing online Runner count), `Memory Bank`;
         - **`Preferences` group**: `Push Notifications toggle`, `Appearance (System / Dark / Light)`, `Language (System / Chinese / English)`, `Haptics toggle`;
         - **`Account & Security` group**: navigates to secondary screen `settings/account.tsx` (hosting `account-security.tsx`: session management, change password, in-app account deletion);
         - **`About & Compliance` group**: external links to Web `Quick Start`, `Privacy Policy`, `Terms of Service` + current App version + `Sign Out`.

### 2.4 Mobile First-Run Onboarding & OLED Dark Visual Polish (`apps/mobile` + `DESIGN.md`)

- **Minimal 3-screen first-run onboarding (`apps/mobile/src/onboarding.tsx`)**:
  - Shown on first login on the device (locally persisted seen flag, skippable from top-right, re-openable from "Me"):
    1. **Meet Kipivo**: your always-on AI engineering teammate;
    2. **Hand Tasks to Your Bots**: dispatch in one sentence from your phone, with attachments and scheduled routines;
    3. **Isolated Work on Your Machine**: run tests in local worktrees, inspect diffs, and approve merges in one tap from mobile.
- **Theme & primitive upgrades (`apps/mobile/src/theme.ts`, `apps/mobile/src/ui.tsx`)**:
  - Refine dark mode into low-noise OLED layers (deep charcoal canvas `#0D0E10`, dark gray rounded cards `#181A1E`, hairline dividers `#262930`) while keeping light mode crisp and paper-layered; add persisted user theme override (`system | dark | light`) and haptics preference toggle;
  - Encapsulate `GroupedCard`, `GroupedRow`, `SegmentedControl`, `DevicePickerSheet`, and `EmptyState`.
- **Documentation sync**: update the `Layout` and `Colors` sections of [DESIGN.md](../../DESIGN.md) with the new cross-platform layout spec and dark card hierarchy.

## 3. Acceptance Criteria

1. **Backend unit tests**: `apps/api` tests cover `routines.listWorkspace` cross-workspace isolation, ownership checks, empty states, and multi-bot aggregate ordering.
2. **Web / Desktop**:
   - Left sidebar transitions cleanly across wide, collapsed, and narrow drawer modes, with zero regressions in keyboard focus and `Escape` focus return;
   - `apps/web/test/build-output.test.ts` passes (zero `@kipivo/blocks` / `@kipivo/client` leakage on public pages);
   - `bun run test:e2e` (Playwright golden path) is completely green;
   - `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
3. **Mobile**:
   - All 4 tabs (`Tasks` / `Routines` / `Discover` / `Me`), top-left device picker Bottom Sheet, segmented control, onboarding skip/replay, and secondary settings screens (sessions / change password / delete account) render and interact cleanly;
   - Pure-logic Mobile unit tests added (device filtering, theme preference, onboarding state);
   - `bun --filter @kipivo/mobile typecheck`, `npx expo-doctor`, and `EXPO_PUBLIC_API_URL=https://next.kipivo.com npx expo export --platform android` all pass.
4. **Repo-wide gates**: `bun run check` and `bunx turbo run typecheck build` are completely green, with all new copy added to both `packages/i18n/messages/en.json` and `zh.json`.
