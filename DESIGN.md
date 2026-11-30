---
colors:
  canvas: "#edf0f4"
  panel: "#ffffff"
  raised: "#f5f7fa"
  ink: "#192432"
  mutedInk: "#4d5e71"
  accent: "#174e9d"
  positive: "#12563c"
  warning: "#794509"
  danger: "#982b36"
  darkCanvas: "#151b23"
  darkPanel: "#1b2430"
  darkInk: "#e9eff6"
  darkMutedInk: "#b0bed0"
  darkAccent: "#9bc3ff"
rounded:
  control: 6px
  panel: 10px
spacing:
  unit: 4px
  controlSmall: 32px
  controlMedium: 40px
  controlLarge: 48px
---

## Overview

Kipivo is a console for directing Bots and reviewing the evidence they produce. Put attention on the current conversation, the next decision, and the evidence behind it. Give public pages a clear path to sign in or read the guide. Web opens the public home at `/` and sends signed-in users to `/console`. Workspace views use `/console/workspaces/$workspaceId/...` on Web and Desktop.

## Colors

The canvas, panel, and raised tokens define surface depth. Blue identifies actions and selection. Green means completed or accepted, amber means attention is needed, and red means failure or a destructive action. Pair status color with text. Aim for at least 4.5:1 for text and 3:1 for large text and focus indicators. The paired light and dark palettes live in `packages/ui/src/theme.css`. On iOS prefer the dynamic system background, label, and separator colors. Android uses the paired Kipivo fallback palette.

## Typography

Use Geist, Inter, then system sans on Web and Desktop. Use system typography on Mobile. Set the console's default text at 14px, supporting labels at 12–13px, panel headings at 16px, and page headings at 24px. Use the mono stack for paths, hashes, logs, and evidence. Size public reading columns to around 70 characters and balance display headings where appropriate.

## Layout

Build on a 4px rhythm with 8px between closely related controls, 12–16px inside panels, and 24–32px between sections. The console keeps the Bot list, conversation, and evidence alongside each other on wide screens. Below 1280px the Run inspector opens as a modal. Below 1024px the Bot list in a conversation opens on demand. On Mobile, use native stack navigation, keep primary actions reachable, and reserve at least 44 logical pixels for touch targets.

## Elevation & Depth

Use one subtle line between adjacent workspace surfaces. Use the modal backdrop only when the inspector occupies the foreground. Keep the transition short, around 160–200ms with ease-out, and respect reduced-motion settings. Return focus to the Run card when dismissing the evidence view with Escape or Close.

## Components

A conversation uses plain message surfaces with stable Run and approval cards. Show state on the card and place detailed logs, artifacts, and diffs in the inspector. Use Alt+M to focus the message field when a modal is closed. On iOS use the native approval button when Expo UI is available. Android and preview builds use the shared native fallback. Send confirmation haptics only after the control plane returns the decision.

## Do's and Don'ts

- State what happened and what the user can do next. Keep a failed operation visible next to the control that initiated it.
- Give empty states a clear next action where one exists. Use the same terminology across displays, notifications, and docs.
- Keep strings in the bilingual catalog. Use visible form labels, keyboard focus, and status text in both languages.
