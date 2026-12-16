# Kipivo Design System (`DESIGN.md`)

This document defines the visual language, tokens, component primitives, and UI rules for Kipivo Desktop (`apps/desktop`) and shared UI (`packages/ui`). Every contributor and AI coding agent MUST follow this guide when creating or modifying UI so the product stays cohesive across light and dark modes.

---

## 1. Visual Direction

- **Tone**: Calm, warm-neutral, macOS-native desktop utility inspired by Perplexity's settings and workspace clarity.
- **Hierarchy over chrome**: Prefer flat single-layer cards with hairline dividers (`border-line`, `divide-line`) over stacked shadows, gradients, or card-in-card nesting.
- **High signal-to-noise**: Keep controls scannable, group related settings under quiet section labels (`text-xs font-medium text-secondary`), and reserve color strictly for status and intent.
- **Light & dark parity**: Always use semantic theme tokens from [`packages/ui/src/theme.css`](./packages/ui/src/theme.css). Never hardcode `#fff`, `#000`, or raw gray hexes.

---

## 2. Color Tokens & Semantics

Defined in [`packages/ui/src/theme.css`](./packages/ui/src/theme.css):

| Token                     | Light                 | Dark        | Usage                                                             |
| ------------------------- | --------------------- | ----------- | ----------------------------------------------------------------- |
| `bg-canvas`               | `#faf9f7`             | `#171615`   | App backdrop, sidebars, inputs, inset chips                       |
| `bg-surface`              | `#ffffff`             | `#343332`   | Primary cards, dialogs, message composer, popovers                |
| `border-line`             | `#221d171c`           | `#ffffff21` | Hairline borders and row dividers (`divide-line`)                 |
| `bg-hover`                | `#2119100a`           | `#ffffff11` | Subtle hover fill, active nav pill, alert surface                 |
| `text-ink`                | `#232220`             | `#f7f5f2`   | Primary labels, headings, button text                             |
| `text-secondary`          | `#716d68`             | `#aaa7a3`   | Subtitles, metadata, timestamps, section titles                   |
| `text-brand` / `bg-brand` | `#ea580c`             | `#ff7a45`   | Brand mark, active mode icons, unread dot, pending review accents |
| `text-accent`             | `#c4421d`             | `#ff8864`   | Errors, destructive actions, uncertain/double-charge warnings     |
| `shadow-picker`           | `0 1px 4px #0e08041c` | same        | Segmented control active pill, composer elevation                 |

### Status Badges & Dots

Use compact rounded pills (`rounded-full border px-2 py-0.5 text-[10px] font-medium`) or `size-2 rounded-full` dots consistently:

- **Completed / Saved / Reused**: `border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300` (dot: `bg-emerald-500`)
- **Running / Active / Truncated**: `border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300` (dot: `bg-amber-500`)
- **Pending Review / Action Needed**: `border-brand/30 bg-brand/10 text-brand` (dot: `bg-brand`)
- **Failed / Denied / Expired / Uncertain Risk**: `border-accent/30 bg-accent/10 text-accent` (dot: `bg-accent`)
- **Neutral / Pending / Stopped / Blocked**: `border-line bg-canvas text-secondary` (dot: `bg-secondary/60`)

---

## 3. Typography & Spacing

- **Font**: System sans (`-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`); `font-mono` for IDs, shortcuts (`kbd`), and request hashes.
- **Scale**:
  - Dialog title: `text-base font-semibold tracking-[-0.01em] text-ink`
  - Conversation title / message body / textarea: `text-sm`
  - Forms, settings rows, lists, buttons, controls: `text-xs`
  - Helper descriptions, timestamps, metadata: `text-[11px] text-secondary`
  - Pills, keyboard shortcuts (`⌘K`), version tags: `text-[10px]`
- **Tabular figures**: Always apply `tabular-nums` to token counts, durations (`ms`), step numbers, and costs.
- **Spacing rhythm**:
  - Between sections in a modal/settings pane: `space-y-5` or `space-y-6`
  - Inside `SettingsCard` rows: `px-4 py-3`
  - Inline control gaps: `gap-2` or `gap-3`

---

## 4. Mandatory Shared Primitives (`@kipivo/ui`)

`@kipivo/ui` bridges `@voidmix/ui` (Base UI + Tailwind v4 + Hugeicons) onto Kipivo's warm-neutral semantic tokens (`packages/ui/src/theme.css`). Always import shared UI primitives from `@kipivo/ui` rather than `@voidmix/ui` directly in apps.

Do **not** redefine local `const field = ...` or `const secondaryButton = ...` strings in feature files. Import directly from `@kipivo/ui`:

- **`Dialog` / `Switch` / `Badge` / `cn`** (`@kipivo/ui`): Voidmix Base UI primitives for focus-trapped accessible dialogs, switches, status badges (with `dot` / `live` indicators), and class merging. Keep Kipivo's own `WorkspaceSettingsDialog`, `SettingsSection`, and `SettingsCard` for settings layout rather than importing `@voidmix/ui/settings`.
- **`SettingsSection`** (`@kipivo/ui`): Standard section heading (`title`, optional right-aligned `action`) + vertical stack (`space-y-2.5`).
- **`SettingsCard`** (`@kipivo/ui`): Single-layer `divide-y divide-line rounded-xl border border-line bg-surface` container for grouped rows.
- **`uiButton`** (`@kipivo/ui`):
  - `uiButton.primary`: One main positive CTA per dialog/form (`确认并执行`, `保存搜索设置`, `确认续跑`).
  - `uiButton.secondary`: Neutral actions (`取消`, `改昵称`, `退出登录`, `查看结果`, `应用上限`).
  - `uiButton.danger`: Irreversible or destructive actions (`永久注销`, `删除`).
- **`uiField`** (`@kipivo/ui`): Unified input and `<select>` styling.
- **Icons (`@kipivo/ui/icons`)**: Powered exclusively by **Hugeicons** (`@hugeicons/react` + `@hugeicons/core-free-icons`, default `strokeWidth={1.8}`, `aria-hidden="true"`).
  - **Never** install or import `lucide-react` or other icon packs.
  - When a new icon is needed, add it to [`packages/ui/src/icons.tsx`](./packages/ui/src/icons.tsx) first, then import from `@kipivo/ui/icons`.
- **Toasts (`@kipivo/ui/toast`)**: Use `toast.success` / `toast.error` for transient confirmations.

---

## 5. Layout & Dialog Conventions

- **Unified Settings Modal** ([`workspace-settings-dialog.tsx`](./apps/desktop/src/features/settings/workspace-settings-dialog.tsx)):
  - `w-[min(94vw,860px)] h-[min(86dvh,680px)]` two-column layout: `220px` `bg-canvas` left navigation rail with `搜索设置` filter + `bg-surface` scrollable right pane.
  - Left rail groups (keep 2–4 items per group): **账户** · **工作区** · **扩展与工具** · **其他**.
- **Focused Task Modals** ([`settings-dialog.tsx`](./apps/desktop/src/features/settings/settings-dialog.tsx)):
  - Default `540px` for simple forms; pass `wide` (`640px`) for data-rich or multi-column modals (Parallel Tasks, Model Calls, Task History, Artifact Reader).
  - Support backdrop click and `Escape` to close.
- **Workspace Header** ([`workspace-header.tsx`](./apps/desktop/src/features/chat/workspace-header.tsx)):
  - Separate conversation-scoped actions (`置顶`, `ID`, `导出`, `返回列表`) from workspace-scoped actions (`搜索 ⌘K`, `Bot`, `定时`, `模型`, `账号设置`) with a subtle `h-4 w-px bg-line` divider.

---

## 6. Hard Rules (Anti-Patterns to Avoid)

1. **No raw `<fieldset>` + `<legend>` for card frames.** Use `SettingsSection` + `SettingsCard`. (Use `<fieldset disabled={busy}>` only invisibly for form disabling, never with borders/legends.)
2. **No native `<details>` / `<summary>` for interactive UI.** Use an explicit `<button aria-expanded={open}>` with a rotating `ChevronDown` icon from `@kipivo/ui/icons`.
3. **No unstyled bare `<button>` elements.** Every clickable action in lists, toolbars, and footers must have clear hit-area padding and hover styling (`uiButton.*` or a pill/ghost button class).
4. **No nested card-in-card-in-card** and **no giant brand logo inside settings modals** (reserve the centered `64px` `KipivoIcon` for the signed-out login screen and empty workspace hero).
5. **No solid black primary buttons for sign-out or destructive actions.** `退出登录` is `uiButton.secondary`; `永久注销` is `uiButton.danger`.
6. **Highlight financial / irreversible risks distinctly.** Uncertain resend confirmations (potential double-charge) and permanent account deletion must sit inside a tinted warning container (`border-accent/25 bg-accent/5`) rather than plain body text.
7. **Prefer event-driven updates over polling.** Drive detail/history views from MyGo events or the conversation subscription cursor (`useTaskDetail.ts`), not `setInterval`/`setTimeout` loops.
8. **Use explicit `loading` state** (not cursor equality heuristics) for async pagination and detail fetches, and clear stale `error` state when a subsequent fetch succeeds.
