# Kipivo Web Design System

Scoped exclusively to `apps/web` (`/` landing, `/login`, `/device`, `/reset-password`). `@kipivo/ui` shared tokens and `apps/desktop` remain independent.

## Visual World

Obsidian-and-alpine-light developer workspace: deep neutral obsidian (`#090a0d`) in dark mode and crisp alabaster (`#fafafa`) in light mode, anchored by real CC0 alpine mountain atmosphere (`alpine-dusk.webp` and `alpine-peaks.webp`), sculpted high-contrast pill actions, luminous glacier sky-blue (`#38bdf8` dark / `#0284c7` light) engineering accents, and emerald (`#10b981`) verified/read-only state indicators.

## Color Tokens (`apps/web/src/styles.css`)

| Token                 | Light                 | Dark                     | Role                                       |
| --------------------- | --------------------- | ------------------------ | ------------------------------------------ |
| `--color-canvas`      | `#fafafa`             | `#090a0d`                | Page ground                                |
| `--color-surface`     | `#ffffff`             | `#111318`                | Elevated cards, workbench, and dialogs     |
| `--color-ink`         | `#0f1115`             | `#f4f5f7`                | Primary typography and controls            |
| `--color-secondary`   | `#5c6370`             | `#8b919d`                | Secondary copy and metadata                |
| `--color-line`        | `rgb(15 17 21 / 10%)` | `rgb(255 255 255 / 10%)` | Hairline rules and structural seams        |
| `--color-accent`      | `#0284c7`             | `#38bdf8`                | Active tabs, icons, node wires, focus ring |
| `--color-brand`       | `#0ea5e9`             | `#38bdf8`                | Secondary stroke in `KipivoIcon`           |
| `--color-destructive` | `#dc2626`             | `#f87171`                | Form errors and destructive alerts         |

## Typography

- **Display & UI**: Self-hosted variable `Onest` (`apps/web/src/assets/fonts/onest-*.woff2`) with CJK system fallbacks (`PingFang SC`, `Hiragino Sans GB`, `Microsoft YaHei`).
- **Code, paths, diffs & ports**: Self-hosted variable `JetBrains Mono` (`apps/web/src/assets/fonts/jetbrains-mono-*.woff2`) with `tabular-nums`.
- **Scale**: Hero H1 `clamp(2.25rem, 5vw, 4.25rem)` at `-0.04em` tracking and `1.06` line-height; section H2 `1.875rem–2.5rem` at `-0.03em`.

## Component Grammar

- **Buttons**: `.btn-primary` (sculpted vertical-sheen pill: dark obsidian in light mode, bright pearl-white in dark mode), `.btn-secondary` (translucent surface pill with hairline border), `.btn-pill-sm` (header/toolbar actions), `.btn-approve` (single-file diff confirmation), `.btn-ghost-sm` (secondary inline controls).
- **Cards**: `.web-card` (`rounded-2xl`, `border-line`, subtle elevation shadow in light, inset hairline highlight in dark) used consistently across `/login`, `/device`, `/reset-password`, and `NotFound`.
- **Interactive Modules**:
  - `WorkbenchDemo`: full-width 2-pane workspace preview (source & permission rail + alpine session banner + expandable steps + `library.rs` diff approval).
  - `SurfacesShowcase`: alpine backdrop stage with floating interactive card and hairline-top 3-column `tablist`.
  - `BoundaryBand`: interactive Rust boundary node-graph with toggleable nodes, `Reset` / `Connect all`, and animated curved SVG Bézier signal paths (gracefully disables flow animation under `prefers-reduced-motion`).
