---
colors:
  canvas: "#faf9f7"
  panel: "#ffffff"
  raised: "#f2f0ec"
  ink: "#141312"
  mutedInk: "#635f5a"
  accent: "#c23e1d"
  positive: "#12563c"
  warning: "#8a4b08"
  danger: "#a61b34"
  darkCanvas: "#0b0b0c"
  darkPanel: "#131315"
  darkInk: "#f4f3f1"
  darkMutedInk: "#9e9a94"
  darkAccent: "#ff8466"
  mobileDarkCanvas: "#0b0b0c"
  mobileDarkPanel: "#131315"
  mobileDarkDivider: "#262528"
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

Kipivo is a console for directing Bots and reviewing the evidence they produce. Put attention on the current conversation, the next decision, and the evidence behind it. Give public pages a clear path to sign in or read the guide. Web opens the public home at `/` and sends signed-in users to `/console`. Workspace views use `/console/workspaces/$workspaceId/...` on Web and Desktop.

## Colors

The canvas, panel, and raised tokens define warm neutral surface depth aligned with the charcoal-and-coral brand mark. Primary actions use ink on the light canvas and warm near-white on the dark canvas. Terracotta coral (`#c23e1d` light / `#ff8466` dark) identifies brand accents, links, focus, and informational states. Green means completed or accepted, amber means attention is needed, and cool crimson means failure or a destructive action. Pair status color with text. Aim for at least 4.5:1 for text and 3:1 for large text and focus indicators. Web and Desktop share the palettes in `packages/ui/src/theme.css`. Mobile uses a warm paper light canvas with white cards. In dark mode, use an OLED-friendly obsidian canvas (`#0b0b0c`), inset cards (`#131315`), and hairline dividers (`#262528`). Mobile follows system appearance by default and applies a user's light or dark preference to the native controls as well.

## Typography

Use Geist, Inter, then system sans on Web and Desktop. Use system typography on Mobile. Set the console's default text at 14px, supporting labels at 12–13px, panel headings at 16px, and page headings at 24px. Use the mono stack for paths, hashes, logs, and evidence. Size public reading columns to around 70 characters and balance display headings where appropriate.

## Layout

Build on a 4px rhythm with 8px between closely related controls, 12–16px inside panels, and 24–32px between sections. Web and Desktop use a 240px workspace sidebar with a 56px collapsed rail. Below 1024px, open navigation from the top bar and return focus to its trigger when it closes. The workspace sidebar stays beside the primary content and the Run inspector from 1280px. Below that width, the inspector opens as a modal. In a Bot conversation, keep the Bot list on demand below 1536px to preserve space for the conversation and evidence. The desktop host reserves space for the window controls.

Mobile uses four native tabs for Tasks, Routines, Discover, and Me. Tasks and Routines share a device filter in the top bar. Put settings and asset links in inset grouped cards. Push details and secondary settings onto the root stack, with dispatch presented as a modal, so the tab bar stays at the top level. Keep primary actions reachable and reserve at least 44 logical pixels for touch targets.

## Elevation & Depth

Use one subtle line between adjacent workspace surfaces. Use the modal backdrop only when the inspector occupies the foreground. Keep the transition short, around 160–200ms with ease-out, and respect reduced-motion settings. Return focus to the Run card when dismissing the evidence view with Escape or Close.

Use CSS transitions for public pages and the Base UI Tabs indicator shared by Tabs, Inbox, and Settings. Web Console and Desktop use one lightweight Motion provider with reduced-motion support for interactive cards and Steer. Keep timeline rows, terminal output, and Diff rows static.

## Components

A conversation uses plain message surfaces with stable Run and approval cards. Show state on the card and place detailed logs, artifacts, and diffs in the inspector. Use Alt+M to focus the message field when a modal is closed. On iOS use the native approval button when Expo UI is available. Android and preview builds use the shared native fallback. Send confirmation haptics only after the control plane returns the decision.

## Do's and Don'ts

- State what happened and what the user can do next. Keep a failed operation visible next to the control that initiated it.
- Give empty states a clear next action where one exists. Use the same terminology across displays, notifications, and docs.
- Keep strings in the bilingual catalog. Use visible form labels, keyboard focus, and status text in both languages.
