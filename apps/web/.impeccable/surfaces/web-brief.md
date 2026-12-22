# Surface Brief: Kipivo Web (`apps/web`)

- **Mode**: Persuade (landing `/`) + Operate (`/login`, `/device`, `/reset-password`)
- **Audience & job**: Software engineers evaluating Kipivo's local-first Rust-bounded coding workspace, then optionally creating an account or approving a desktop device code.
- **Constraints**: `apps/web` only (`@kipivo/ui` and `apps/desktop` untouched); full `en` + `zh-CN` SSR & instant switching; full Light / Dark / System support; preserve all routes and `tests/web.spec.ts` contracts; zero fabricated logos, ratings, or pricing.

## Direction contract

- **THESIS**: A calm, atmospheric, obsidian-and-alpine-light developer product portal that opens with a centered thesis directly above a spacious, live Kipivo desktop workbench window—refusing both cluttered split-hero SaaS templates and experimental print costumes.
- **OWN-WORLD**: Deep neutral obsidian (`#090a0d`) and elevated graphite (`#111216`) in dark mode paired with crisp alabaster (`#fafafa`) and pure white (`#ffffff`) in light mode; subtle real CC0 alpine mountain horizon photography; self-hosted `Geist` + `Geist Mono` typography; sculpted high-contrast pill buttons (soft white-to-silver in dark, deep charcoal in light); restrained sky-blue (`#38bdf8` / `#0284c7`) and emerald (`#10b981`) engineering signals.
- **STORY**: Visitors immediately understand Kipivo runs Built-in Node.js, Codex CLI, Pi, and ACP locally under Rust isolation, test the live workbench window (switch agents, expand verified steps, approve/reject `library.rs`), wire and inspect the interactive Rust boundary node graph, explore Desktop / CLI / Background Daemon workflows, and open `/login` or `/device`.
- **FIRST VIEWPORT**: Centered transparent-to-frosted top bar (`Kipivo`, `Architecture`, `Workflows`, `Account`, language/theme switcher); generous centered headline ("A local coding agent that stays under your control."), tight subcopy, sculpted primary pill CTA (`Open account portal ->`) + subtle dark/glass secondary CTA (`Explore on GitHub`), anchoring a wide, luminous interactive Kipivo workspace window framed over a dim alpine twilight ridge.
- **FORM**: `seed: none (pinned)` — user pinned "https://ui.aceternity.com/page-preview/inference-landing-page 这种好看吗" and confirmed "可以" to build `apps/web` to that craft bar and structure.
- **FINISH**: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
