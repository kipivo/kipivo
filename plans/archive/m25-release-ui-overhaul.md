# M25: Release-Grade UI/UX Overhaul (Airy Precision · Pure Apache-2.0)

> **Execution Order**: Wave 6 · Pre-release UI initiative (immediately after M24, split into four independently screenshot-verifiable sub-phases `M25A – M25D`).
> **Prerequisites**: `M0 – M24` are merged into `main` and both `bun run check` and `bun run test:e2e` are completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), and [DESIGN.md](../../DESIGN.md) before starting.
>
> **Engineering & Compliance Guardrails**:
>
> - **100% Clean-Room Apache-2.0**: all visual and motion code is written natively on top of existing `shadcn + @base-ui/react + Tailwind v4 + tw-animate-css` and MIT-licensed `motion` (`motion/react`); never mix in proprietary commercial UI source code or files carrying proprietary license headers.
> - **Strict cross-platform & package dependency boundaries**:
>   - `packages/ui` targets Web / Desktop only and imports no other `@kipivo` packages; all Tailwind v4 `@theme` tokens and motion primitives live in `packages/ui`.
>   - `packages/blocks` must never import Tauri, Expo, or React Native APIs or branch on `if (isDesktop)`.
>   - `apps/mobile` must never import `packages/ui`, `packages/blocks`, or `motion`; align palette, radii, status colors, and typographic rhythm natively in React Native styles only.
>   - Public pages (`landing.tsx`, `(marketing)`, `(docs)`, `(auth)`) must never import `packages/blocks` or `packages/client`, keeping `apps/web/test/build-output.test.ts` public-bundle isolation green.
> - **High-frequency performance guardrail**: never apply `motion` / `layout` JS animations to individual rows in 500+ streaming timeline events, raw terminal logs, or 5,000+ line diffs; never double-stack modal animations on top of `@base-ui/react`'s `starting-style`.
> - **Zero functional or accessibility regression**: preserve all existing RPC contracts, permission boundaries, and core interactions; keep bilingual copy (`packages/i18n`), keyboard focus, `prefers-reduced-motion`, contrast (body text ≥ 4.5:1), and all 24 existing E2E tests green.

---

## 1. Goals & Visual Direction

Elevate Kipivo from a "functional prototype admin dashboard" to a **release-grade AI Agent control plane** anchored in **Airy Precision**:

- **Leave heavy enterprise gray-blue boxes behind**: replace the `#edf0f4` gray-blue backdrop and `#174e9d` legacy blue buttons with a high-contrast neutral canvas, crisp white/deep-ink elevated cards, hairline borders, and restrained dual-layer soft shadows;
- **Foreground core AI Agent workflow primitives**: make the **Agent Inbox (`Needs you / Running / Done`)**, **minimal floating bottom dispatch composer**, **real-time `Steer / Queue` interventions**, **Subagent tree & stage timing waterfall**, and **Proof-of-Work Diff review bench** scannable at a glance with one-click decisions;
- **Restrained, unified motion**: Tabs, Inbox, and Settings use Base UI `Tabs.Indicator` with CSS transitions. Public pages use CSS only. Console uses lightweight Motion for card expansion, Steer slide-in, and subtle state micro-feedback.

---

## 2. Phased Deliverables (`M25A – M25D`)

### M25A: Design System Foundation, `theme.css` Upgrade, Atomic Primitives & Lightweight `motion` Infrastructure

- **Update [DESIGN.md](../../DESIGN.md) & `packages/ui/src/theme.css`**:
  - **Light canvas**: crisp neutral canvas `#fafafa`, pure white cards `#ffffff`, soft secondary surface `#f4f4f5`, deep ink body `#111318`, secondary text `#5c6470`, hairline borders `rgba(17, 19, 24, 0.09)` (fallback `#e5e7eb`), deep-ink primary button `#111318` (foreground `#ffffff`) + precise info blue `#2563eb`;
  - **Dark canvas (OLED-friendly neutral charcoal)**: canvas `#0a0b0e`, cards `#121418`, elevated `#181b21`, body `#f3f4f6`, secondary `#9aa3b2`, hairline borders `rgba(255, 255, 255, 0.09)` (fallback `#232730`), bright primary button `#f3f4f6` (foreground `#0a0b0e`);
  - **Semantic status pill palette**: `running` (soft blue fill + high-contrast blue text), `needs-you` (soft amber fill + amber text), `done` (soft emerald fill + emerald text), `failed` (soft rose fill + rose text), `neutral` (neutral gray); all supporting subtle breathing pulse dots (respecting `prefers-reduced-motion`);
  - **Elevation shadows & typography**: add `--shadow-card`, `--shadow-float`, `tabular-nums` numeric utility classes, and a clean type/line-height scale.
- **Lightweight `motion` foundation (`package.json` + `packages/ui/src/motion.ts` + `apps/web` + `apps/desktop`)**:
  - Pin `motion` (MIT) in the root `package.json` `catalog`, imported only in `packages/ui` (and `packages/blocks` as needed);
  - Add `packages/ui/src/motion.ts` exporting `<MotionRoot>` (wrapping `<LazyMotion features={domAnimation} strict>` + `<MotionConfig reducedMotion="user">`), `m`, unified `easeOut` / `snappySpring` (`160–200ms`), and safe disclosure primitives;
  - Mount `<MotionRoot>` only in Web `(console)` and Desktop app shells; configure `reducedMotion: "reduce"` in `tests/e2e/playwright.config.mts` to prevent animation flakiness;
  - Zero Motion JS on public pages, and `domAnimation` only across all usages. Ensure above-the-fold Motion content uses `initial={false}` for zero hydration flicker.
- **Upgrade `packages/ui/src/components/*`**:
  - `Button`: add `subtle` / `destructive` / `pill` variants with subtle press feedback and unified focus rings;
  - `Badge`: upgrade to soft rounded pills with optional status dots (including `pulse`);
  - `Tabs`: use Base UI `Tabs.Indicator` for smooth underline/pill sliding indicators;
  - Add `Card`, `EmptyState`, and `Skeleton` display primitives; polish radii, hairline borders, and subtle shadows on `Input`, `Textarea`, `Select`, `Dialog`, `Popover`, `DropdownMenu`, and `Command`.

### M25B: Public Marketing Site `/`, Docs `/docs` & Sign-In Entry `/sign-in` Overhaul (Persuade & Read)

- **Public marketing site (`apps/web/src/public-site.tsx`, `landing.tsx`, `public-footer.tsx`)**:
  - Maintain strictly zero `packages/blocks` / `packages/client` imports to preserve public-bundle isolation;
  - Upgrade sticky top navigation (brand mark, Docs, language toggle, Sign in pill button);
  - Hero section: crisp headline + one-line value proposition + primary/secondary CTAs (Open Console / Quick Start) + polished **semantic product preview card** (illustrating Agent Inbox `Needs you / Running / Done` flow and Proof-of-Work Diff review card using CSS only, fully localized in English and Chinese);
  - Three-part core workflow narrative: **Dispatch Anywhere** (Web / Desktop floating bar / Mobile / IM) → **Isolated Execution & Verification** (local Worktree + `.kipivo.toml` checks) → **Evidence-Driven Review & Merge** (split Diff, inline comments, one-click merge or keep branch);
  - Multi-platform download section (Web / Desktop / copyable 3-line CLI install / Android APK download link) and clean compliance footer.
- **Docs `/docs` & Auth pages `/sign-in`, `/desktop-sign-in`, `/mobile-sign-in`, `/invitations/$token`**:
  - Optimize `/docs` for 70ch reading measure, numbered step cards, and crisp terminal command blocks;
  - Unify sign-in, authorization, and invitation pages into centered high-craft cards with consistent visual hierarchy and error states across Passkey / 2FA / GitHub / email-password flows.

### M25C: Console Shell, Core Agent Interaction Views & Diff Review Bench Overhaul (Operate)

- **Console shell & navigation (`sidebar.tsx`, `layout.tsx`, `command-bar.tsx`)**:
  - Redesign the 240px sidebar and 56px collapsed rail: remove visual border clutter in favor of subtle surface tints and hairline dividers, highlighting the workspace switcher, pending count pills, airy nav grouping, and active state;
  - Upgrade the `Cmd+K` command palette into a floating glass/micro-shadow overlay with clearer group headers.
- **Minimal dispatch composer & Bot thread (`dispatch.tsx`, `quick-dispatch.tsx`, `bot-conversation.tsx`, `bot-run.tsx`, `bot-approval-card.tsx`)**:
  - Reshape the bottom composer into a floating rounded card: spacious text area on top, single compact bottom action row with flow mode pill (`Run / Analyze / Wait for Go`), project/Runner picker, attachment upload, and send button;
  - Remove excess box borders from conversation messages, distinguishing user bubbles from clean Bot prose, and render Run status cards with soft borders, status pills, and tabular duration/cost metrics;
  - Add crisp amber "Needs you" visual anchors and smooth slide-in feedback to all three in-flight interactive approval cards (Permission Diff / Question / Plan) and `Steer / Queue` controls.
- **Core Agent views (`inbox.tsx`, `subagent-result.tsx`, `run-timings.tsx`, `run-controls.tsx`)**:
  - **Agent Inbox**: support `Needs you / Running / Done` group filtering (Base UI `Tabs.Indicator` slider) and `AnimatePresence` card expansion surfacing latest steps plus quick Approve / Reject / Open actions; stays mounted on `/activity`, with the first two tabs backed by existing workspace activity and `Done` listing only `run_completed` / `run_failed` notifications received by the current user in that workspace (reusing existing notification pagination). Bell unread semantics and existing keyboard shortcuts stay unchanged;
  - **Subagent tree & trace timing waterfall**: connect parent Runs to child Runs with fine guide lines, stage duration bars, and tabular metrics; keep high-frequency streaming event lists free of JS animation.
- **Proof-of-Work Diff review bench (`diff-review-pane.tsx`, `diff-file-tree.tsx`, `unified-diff.tsx`, `run-delivery.tsx`, `ai-review.tsx`)**:
  - Establish clear visual hierarchy between file tree and code viewport, surfacing pass/fail check badges upfront;
  - De-clutter inline comments, truncation banners, and AI pre-review summary cards, anchored by a sticky bottom review action bar (Approve & Merge / Keep Branch / Reject).

### M25D: Settings Multi-Section IA Refactor, `/ops` Alignment & Mobile Visual Unification

- **Settings IA refactor (`packages/blocks/src/console/settings.tsx` & sub-panels)**:
  - Split the single vertically stacked 10+ card Settings page into a structured **multi-section Settings Center** (desktop left sub-nav / narrow-screen scrollable top tabs with Base UI `Tabs.Indicator`):
    1. **General**: appearance theme, language, diagnostics toggle, account/workspace default model & approval preferences;
    2. **Team**: member management, role updates, invite links, primary ownership transfer, and team workspace deletion (automatically hidden for personal workspaces);
    3. **Billing & Usage**: unify legacy `settings.usage` and newer `UsageSettings` alongside plan/Credits billing;
    4. **Security**: Passkey, 2FA/recovery codes, sessions, and account deletion;
    5. **Models & Rules**: BYOK model credentials, sensitive-path project rules, `/` prompt snippets, and curated Connector directory entry;
    6. **Data**: authorized workspace export and guidance;
  - Preserve compatibility with existing anchor/focus params (e.g., `?focus=memory:...` jumps cleanly).
- **`/ops` internal ops console alignment (`apps/web/src/ops-dashboard.tsx`)**: inherit new tokens, status pills, tabular metrics, and soft table styling with zero behavioral changes.
- **Mobile visual alignment (`apps/mobile`)**:
  - Align light and OLED dark canvas/card colors in `apps/mobile` with the updated `DESIGN.md`, along with status pill palettes, 4-Tab header spacing, hairline card borders, and empty states—strictly without importing `@kipivo/ui` or `motion`.

---

## 3. Acceptance Criteria

1. **Multi-viewport visual screenshot verification** (confirmed in a live browser after each sub-phase):
   - Cover `1440px` (wide), `1024px` (narrow), and `390px` (mobile) × Light / Dark themes across `/`, `/docs`, `/sign-in`, Console chat/Inbox, Diff review bench, and every Settings section—verifying zero text truncation, zero horizontal overflow, sufficient contrast, and zero SSR initial-paint flicker.
2. **Compliance & boundary verification**:
   - Confirm zero proprietary commercial UI code is introduced and the entire repo remains pure Apache-2.0;
   - `apps/web/test/build-output.test.ts` passes (zero `blocks` / `client` leakage on public pages);
   - `oxlint` passes (`apps/mobile` has zero `ui`/`blocks` imports; `packages/ui` imports no other `@kipivo` packages).
3. **Full engineering gates**:
   - `bun run check` is completely green;
   - `bunx turbo run typecheck build` is completely green;
   - `bun run test:e2e` passes completely (zero uncaught console errors or React warnings);
   - Mobile `typecheck` + `expo-doctor` + Android Metro export pass;
   - Desktop `cargo check` + `cargo test` pass.
