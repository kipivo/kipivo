---
colors:
  background: "#faf9f7"
  card: "#ffffff"
  foreground: "#211b18"
  primary: "#2b211c"
  accentForeground: "#a52f15"
  info: "#235d91"
  success: "#12563c"
  warning: "#834408"
  destructive: "#a61b34"
  darkBackground: "#0e0d0d"
  darkCard: "#171514"
  darkForeground: "#f6f0eb"
  darkAccentForeground: "#ff9b81"
rounded:
  control: 8px
  panel: 14px
spacing:
  unit: 4px
  controlSmall: 32px
  controlMedium: 40px
  controlLarge: 48px
---

## Overview

Kipivo is a console for directing Bots and reviewing the evidence they produce. Put attention on the current conversation, the next decision, and the evidence behind it. Give public pages a clear path to sign in or read the guide. Web serves the public home at `/` for all visitors and offers signed-in visitors a link to `/console`. Workspace views use `/console/workspaces/$workspaceId/...` on Web and Desktop.

## Colors

Kipivo uses warm paper, a quiet sidebar, and charcoal surfaces in dark mode. Terracotta marks links, focus, and selected actions. Use the Tailwind utilities defined in `packages/ui/src/theme.css`. The theme stylesheet is the source of truth for both color schemes.

| Role                                            | Utilities                                                                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document and reading text                       | `bg-background`, `text-foreground`                                                                                                                                  |
| Contained content and overlays                  | `bg-card` with `text-card-foreground`, `bg-popover` with `text-popover-foreground`                                                                                  |
| Primary, secondary, and selected controls       | `primary`, `secondary`, `accent` and their paired foregrounds                                                                                                       |
| Quiet surfaces and secondary text               | `bg-muted`, `text-muted-foreground`                                                                                                                                 |
| Navigation                                      | `sidebar` and its foreground, primary, accent, border, and ring roles                                                                                               |
| Dividers, form boundaries, and focus indicators | `border-border`, `border-input`, `ring-ring`                                                                                                                        |
| Run states                                      | `info`, `success`, and `warning` pair with matching soft backgrounds or foregrounds. Errors and destructive actions use `destructive` and `destructive-foreground`. |
| Chart series                                    | `chart-1` through `chart-5`                                                                                                                                         |

Web and Desktop activate dark styles with `data-theme="dark"`. The document tracks the operating system by default and applies the console preference when set. Mobile uses corresponding native colors and applies the preference to native controls. Pair status colors with text. Keep text contrast at 4.5:1 or higher and large text and focus indicators at 3:1 or higher.

## Typography

Use Geist, Inter, then system sans on Web and Desktop. Use system typography on Mobile. Set the console's default text at 14px, supporting labels at 12–13px, panel headings at 16px, and page headings at 24px. Use the mono stack for paths, hashes, logs, and evidence. Size public reading columns to around 70 characters and balance display headings where appropriate.

## Layout

Build on a 4px rhythm with 8px between closely related controls, 12–16px inside panels, and 24–32px between sections. Web and Desktop use a 240px workspace sidebar with a 56px collapsed rail. Below 1024px, open navigation from the top bar and return focus to its trigger when it closes. Bot views use a flush, viewport-height workbench with independent scrolling for the thread list and the conversation. The desktop host reserves space for the window controls. From 1024px, a 56px workspace rail sits beside a persistent Bot list. Below 1024px, the workspace uses its navigation drawer and the conversation header opens the Bot list on demand. On the Bot index, the list fills the available mobile canvas.

From 1280px, the context inspector opens by default as a floating card beside the conversation, with a toggle in the header. Below 1280px, the same toggle opens a right-side sheet. The inspector shows the runner environment, Git and delivery, and active and recent run lineage. Run entries and approvals open a focused evidence view with the timeline and diff beside each other on wide screens and stacked on narrow screens.

Mobile uses four native tabs for Tasks, Routines, Discover, and Me. Tasks and Routines share a device filter in the top bar. Put settings and asset links in inset grouped cards. Push details and secondary settings onto the root stack, with dispatch presented as a modal, so the tab bar stays at the top level. Keep primary actions reachable and reserve at least 44 logical pixels for touch targets.

## Elevation & Depth

Use one subtle line between adjacent workspace surfaces. Use a backdrop for modal interactions. Keep the transition short, around 160–200ms with ease-out, and respect reduced-motion settings. Return focus to the action that opened evidence when dismissing it with Escape or Close.

Use CSS for control states, Base UI popups and the tab indicator. Use the shared `MotionRoot` for individual console card transitions and queue or inbox changes. Streamed timelines, raw terminal output, and diff lines stay static. Honor reduced-motion preferences in CSS and Motion.

## Components

Use Base UI for interactive primitives and render labels in both supported languages. Let Bot messages use plain reading surfaces and reserve cards for runs, approvals, and other actionable evidence. Keep keyboard dispatch shortcuts, visible form labels, persistent approval results, and native approval feedback in their existing workflows.

## Do's and Don'ts

- State what happened and what the user can do next. Keep a failed operation visible next to the control that initiated it.
- Give empty states a clear next action where one exists. Use the same terminology across displays, notifications, and docs.
- Keep strings in the bilingual catalog. Use visible form labels, keyboard focus, and status text in both languages.
