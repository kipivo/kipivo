# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Software engineers working on private repositories use the Kipivo desktop app on macOS and Windows. Linux users work in the standalone Kipivo CLI.

## Product Purpose

Kipivo's web app (`apps/web`) serves two roles on one cohesive surface:

1. **Public introduction (`/`)**: Explain and prove Kipivo's local coding workspace—bundled Bun agent, Codex CLI, Pi, and external ACP agents, read-only defaults, per-file diff approval, local PTYs, and background CLI daemon—without requiring sign-in or calling account APIs.
2. **Sign-in, account & device portal (`/login`, `/console`, `/device`, `/reset-password`)**: Let desktop and CLI users optionally create an account, manage linked sign-in methods, rotate passwords, revoke active desktop sessions, and explicitly approve or deny browser device-code sign-in requests.

## Positioning

The Go host owns desktop permissions, project handles and per-file approval. The bundled Rust helper reads Git status and HEAD for change previews, provides code structure tools and runs sandboxed commands on macOS. Chats start read-only. Model traffic goes directly to the chosen provider.

## Operating Context

- Engineers inspect Kipivo in desktop and mobile browsers before installing the Kipivo desktop app or standalone CLI, and return in the system browser when approving a desktop device code (`/device?user_code=...`) or managing sessions (`/login`).
- Full English (`en`) and Simplified Chinese (`zh-CN`) localization with SSR cookie/header negotiation and instant cross-tab switching without losing form state.
- Supports Light, System, and Dark appearance preferences persisted via `@kipivo/ui` `ThemeProvider`.

## Capabilities and Constraints

- The signed-in console shows **Services & keys** at `/console?section=services` when account web search is available. It displays the last four characters and timestamps, offers an empty replacement field and asks for confirmation before removal. This setting affects all signed-in devices.
- A new website version offers **Refresh** and **Later**. Keep unfinished forms intact until the user chooses to reload.

- Scope of the visual system redesign: `apps/web` only (`/` landing, `/login`, `/device`, `/reset-password`). `@kipivo/ui` shared tokens and `apps/desktop` remain untouched.
- Built on TanStack Start + React 19 + Tailwind CSS v4 + `@kipivo/ui` (`@voidmix/ui` primitives) + `@kipivo/i18n/web`.
- Preserves existing URL structure (`/`, `/login`, `/device`, `/reset-password`), route groups (`(landing)`, `(auth)`), Better Auth + oRPC account flows, and Playwright E2E coverage (`tests/web.spec.ts`).
- No fabricated metrics, customer logos, benchmarks, pricing tiers, or testimonials. Demonstration data in interactive previews must be clearly labeled synthetic.

## Brand Commitments

- Name: **Kipivo**.
- Preserve the existing geometric `K` mark (`KipivoIcon` from `@kipivo/ui`), recolored and adapted to the new `apps/web` palette.
- Voice: direct, engineering-literate, verifiable—proves boundaries and behavior rather than making vague AI promises.
- User-pinned aesthetic craft bar: sleek modern developer product polish inspired by `https://ui.aceternity.com/page-preview/inference-landing-page` — centered atmospheric hero over a spacious full-width product stage, deep obsidian dark mode + crisp alabaster daylight mode, subtle real alpine mountain atmosphere, sculpted tactile pill CTAs, interactive node-graph architecture topology, and clean borderless feature rows, with zero fabricated logos, ratings, or pricing.

## Evidence on Hand

- Real architecture and runtime facts documented in `README.md`, `ARCHITECTURE.md`, `docs/desktop/architecture.md` and the [Kipivo CLI](../../docs/cli.md#run-on-linux) guide.
- Real working account, device-code approval, and password reset flows backed by Better Auth and oRPC.
- No customer logos, third-party press quotes, or pricing plans exist; never fabricate them.

## Product Principles

1. **Boundaries are architectural, not decorative**: Make the separation between transcript UI, Go host, Rust helper, local runtimes and model providers immediately legible.
2. **Local first, account optional**: Never gate understanding or local usage behind sign-in; position `/login` and `/device` as clean control surfaces for optional desktop authorization.
3. **Prove by mechanism**: Show concrete controls—source switching, read-only locks, single-file diff approval, CLI commands—instead of abstract slogans.
4. **Bilingual and theme-native from first paint**: Both `en` and `zh-CN`, light and dark, desktop and narrow mobile viewports must feel first-class.

## Accessibility & Inclusion

- WCAG AA contrast (≥4.5:1 body, ≥3:1 large text), visible keyboard focus rings, full keyboard navigation, `prefers-reduced-motion` respect, and zero horizontal overflow down to 320px viewports.
