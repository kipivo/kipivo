# M27: Monorepo Package Modularization — `@kipivo/diff`, `@kipivo/chat`, `@kipivo/blocks` Subpath Exports, `@kipivo/agent-runtime` & API Boundary Rules

> **Execution Order**: Post-M26 Structural Hardening (pure modularization & boundary enforcement — zero behavior regressions, zero DB schema/migration changes, zero Runner WS wire protocol changes).
> **Prerequisites**: `M0 – M26` are merged into `main` and `bun run check` is green. Read [AGENTS.md](../AGENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md), and [.oxlintrc.json](../.oxlintrc.json) before starting.
>
> **Architecture & Engineering Guardrails**:
>
> - Update [ARCHITECTURE.md](../ARCHITECTURE.md) and [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md) **before or alongside** creating the new workspace packages, documenting each package's layer, consumers, and isolation rationale.
> - Every new workspace package MUST satisfy Kipivo's three-layer shared-package policy (`>= 2` real consumers or clear heavy-dependency / bundle / test-runtime isolation):
>   - **Web-only rendering layer**: `@kipivo/diff` (consumed by Web & Desktop via `@kipivo/blocks` and `@kipivo/chat`; isolates `@tanstack/react-virtual`, `react-markdown`, `remark-gfm`) and `@kipivo/chat` (consumed directly by Web & Desktop Bot/Activity routes; isolates ~6.5k LOC conversation UI from non-chat console pages).
>   - **Server foundation layer**: `@kipivo/agent-runtime` (isolates `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, and pure prompt compilation/tool-loop logic from PostgreSQL, Drizzle, Redis, and Hono so unit tests execute cleanly without DB preload).
> - Do **not** split DB-transactional control-plane slices (`bots`, `runs`, `routines`, `approvals`, `billing`) out of `apps/api` — they share `Tx` and `transitionRun()` and stay cohesive inside `apps/api` with `.oxlintrc.json` internal layer boundaries instead.
> - Do **not** add any new external npm packages; only reorganize existing catalog dependencies across workspace manifests and update `bun.lock` via `bun install`.
> - Maintain strict acyclic dependency direction:
>   - Frontend: `apps/{web,desktop}` -> `@kipivo/chat` -> `@kipivo/blocks` -> `@kipivo/diff` -> `@kipivo/ui`
>   - Backend: `apps/api` -> `@kipivo/agent-runtime` -> `@kipivo/protocol`
> - Do **not** weaken, skip, or delete any existing tests, `knip` rules, `check-policy` checks, or `.oxlintrc.json` restrictions. `bun run check` and all production builds (`web`, `desktop`, `api`) must pass 100% green.

## 1. Goals

Break up Kipivo's two growing monoliths (`packages/blocks` at ~21k LOC and `apps/api` at ~24.5k LOC) along natural dependency and bundle boundaries while preserving full compatibility across Web, Desktop, Mobile, API, and Docker deployments:

1. **Frontend Rendering Isolation (`@kipivo/diff` + `@kipivo/chat` + `@kipivo/blocks` Subpath Exports)**:
   - Extract heavy diff, timeline, virtualized list, and markdown rendering into `packages/diff` (`@kipivo/diff`).
   - Extract Bot conversation, composer, sidebar, inspector, and activity views into `packages/chat` (`@kipivo/chat`).
   - Slim `packages/blocks` (`@kipivo/blocks`) into the console shell, host/console contexts, shared approvals, and granular subpath exports per console page so Vite / TanStack Router code-splits routes cleanly instead of importing one giant barrel.
2. **Backend Runtime Isolation (`@kipivo/agent-runtime`) & Internal Layer Enforcement**:
   - Extract pure/DB-free LLM runtime adapters (`pi-runtime`, `pi-tools`, `runtime`, `voice-audio`, `context-compiler`, and pure metering/loop helpers) into `packages/agent-runtime` (`@kipivo/agent-runtime`) with zero Postgres/Redis/Hono dependencies.
   - Enforce internal layer boundaries inside `apps/api/src/` via `.oxlintrc.json` so domain and coordination modules cannot reverse-import HTTP/app entrypoints or transport layers.
3. **Full Toolchain, CSS, Docker & Lint Synchronization**:
   - Keep Tailwind v4 `@source` directives (`apps/web/src/app.css`, `apps/desktop/src/app.css`), `apps/api/Dockerfile` production install filters, `knip.json`, `scripts/check-policy.ts`, and `.oxlintrc.json` completely synchronized with the new workspace graph.

## 2. Deliverables (Implementation Details)

### 2.1 Architecture & Lint Boundary Updates (`ARCHITECTURE.md`, `architecture/monorepo-and-clients.md`, `.oxlintrc.json`)

- **Update [ARCHITECTURE.md](../ARCHITECTURE.md)**:
  - Update the Mermaid dependency diagram to include `diff["packages/diff"]`, `chat["packages/chat"]`, and `agentRuntime["packages/agent-runtime"]` with exact one-way arrows:
    - `shells["apps/web · apps/desktop"] --> chat["packages/chat"]`
    - `shells --> blocks["packages/blocks"]`
    - `chat --> blocks`, `chat --> diff`, `chat --> ui`, `chat --> i18n`, `chat --> client`, `chat --> protocol`
    - `blocks --> diff`, `blocks --> ui`, `blocks --> i18n`, `blocks --> client`, `blocks --> protocol`
    - `diff --> ui`, `diff --> i18n`, `diff --> client`, `diff --> protocol`
    - `api["apps/api"] --> agentRuntime["packages/agent-runtime"]`
    - `agentRuntime --> protocol`
  - Document each new package's layer and rationale in [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md).
- **Update [.oxlintrc.json](../.oxlintrc.json)**:
  - **Web rendering layer rules**:
    - Extend `react/forbid-elements` (forbidding raw `<select>`) to `packages/{diff,chat}/src/**/*.{ts,tsx,js,jsx}`.
    - Forbid `@tauri-apps/**`, `@kipivo/db`, `expo*`, `react-native*`, and `@kipivo/agent-runtime` inside `packages/{diff,chat}/src/**`.
    - Forbid `packages/diff/src/**` from importing `@kipivo/blocks`, `@kipivo/blocks/**`, `@kipivo/chat`, `@kipivo/chat/**`.
    - Forbid `packages/blocks/src/**` from importing `@kipivo/chat`, `@kipivo/chat/**`.
    - Extend `packages/{client,protocol,i18n}/src/**` restrictions to also forbid `@kipivo/diff`, `@kipivo/chat`, `@kipivo/agent-runtime`.
    - Extend `apps/mobile/**`, `docs/src/**`, and public/auth Web routes (`apps/web/src/routes/({auth,marketing,docs})/**`, `index.tsx`, etc.) to also forbid `@kipivo/diff`, `@kipivo/chat`, `@kipivo/agent-runtime`.
    - Forbid `apps/{web,desktop}/**` from importing `@kipivo/agent-runtime` (server-only).
  - **Server foundation layer rules (`packages/agent-runtime`)**:
    - Forbid `process.env` (`node/no-process-env`) and `Bun.env` inside `packages/agent-runtime/src/**/*.ts` (excluding `*.test.*`).
    - Forbid `@kipivo/db`, `@kipivo/db/**`, `drizzle-orm`, `hono`, `better-auth`, `@kipivo/ui`, `@kipivo/blocks`, `@kipivo/diff`, `@kipivo/chat`, and `**/apps/**` inside `packages/agent-runtime/src/**`.
  - **Internal `apps/api/src/` layer rules**:
    - Forbid `apps/api/src/{bots,runners,routines,sandbox,billing,productivity,coordination}/**/*.ts` from importing `../app` or `../index` (HTTP bootstrap must sit strictly above domains).
    - Forbid `apps/api/src/{coordination,runners,routines,sandbox,billing}/**/*.ts` and `apps/api/src/productivity/notification-gate.ts` from importing `../rpc`, `../rpc/**`, `../mcp-server`, `../mcp-server/**`.

### 2.2 Extract `@kipivo/diff` (`packages/diff`)

- **Create `packages/diff/`** with `package.json`, `tsconfig.json`, and `tsconfig.test.json` matching `packages/blocks` conventions (`"type": "module"`, `"private": true`, catalog versions, `typecheck` + `test` scripts).
- **Move heavy diff/timeline/markdown rendering modules** out of `packages/blocks/src/` into `packages/diff/src/`:
  - `review/*` (`DiffReviewPane`, `AiReview`, `UnifiedDiff`, `DiffViewport`, `DiffLines`, `RunDelivery`, `ReviewActions`, `ReviewComments`, `VisualPreview`, etc.)
  - `timeline/*` (`AgentTimeline`, `RunElapsed`, `TimelineSteps`, `TimelineEvent`, `RawTerminal`, etc.)
  - `virtual-rows.ts` (owns `@tanstack/react-virtual`)
  - `markdown.tsx` (`BotMarkdown`, owning `react-markdown` + `remark-gfm`)
  - Lightweight shared render primitives required by `diff`, `blocks`, and `chat`:
    - `render-host.tsx`: minimal `RenderHostProvider` / `useRenderHost` context carrying `{ copyText?: (text: string) => void | Promise<void> }`
    - `copy-text-button.tsx` (`CopyTextButton`, consuming `useRenderHost`)
    - `shared.tsx` (`Panel`, `RunBadge`, `useAction`)
    - `attachments.tsx` (`AttachmentList`, `saveDownloadedFile`, `useFileSelection`, `FileInput`, `FileAttachButton`, `FileSelectionList` — or keep file upload selection in `blocks` and keep `AttachmentList` + `saveDownloadedFile` in `diff` cleanly without duplication!)
- **Bridge `HostProvider` seamlessly**:
  - In `packages/blocks/src/host.tsx`, wrap `<HostContext.Provider>` children with `<RenderHostProvider copyText={capabilities.copyText}>` so every existing Web/Desktop host and test using `HostProvider` continues working with zero caller changes.
- **Move tests**:
  - Move `diff-review-pane.test.tsx`, `agent-timeline.test.tsx`, `markdown.test.tsx`, `virtualized-views.test.tsx` (and any review/timeline unit tests) into `packages/diff/src/` and ensure `bun --filter @kipivo/diff test` passes cleanly.
- **Clean up `packages/blocks/package.json`**:
  - Add `"@kipivo/diff": "workspace:*"` to `packages/blocks/package.json`.
  - Remove direct dependencies on `@tanstack/react-virtual`, `react-markdown`, and `remark-gfm` from `packages/blocks/package.json` once no file in `packages/blocks` imports them directly.

### 2.3 Extract `@kipivo/chat` (`packages/chat`) & Slim `@kipivo/blocks` with Subpath Exports

- **Decouple the 2 tiny shared helpers in `packages/blocks` before extracting `bots/`**:
  - Move the shared settings form primitives (`packages/blocks/src/bots/bot-settings/shared.tsx` — used by `console/integrations.tsx`, `console/github-connector-form.tsx`, `console/mcp-server-form.tsx`, and Bot settings) into `packages/blocks/src/settings-primitives.tsx` (exported via `@kipivo/blocks/chat-support`).
  - Keep `ApprovalCard` (`bot-approval-card.tsx`, `approval-actions.tsx`, `approval-interaction.tsx` — used by both `console/run.tsx` and Bot chat) inside `packages/blocks/src/approvals/` (exported via `@kipivo/blocks/chat-support`), eliminating any circular dependency between `@kipivo/blocks` and `@kipivo/chat`.
- **Create `packages/chat/`** (`@kipivo/chat`) with `package.json`, `tsconfig.json`, and `tsconfig.test.json`:
  - Move the remaining Bot conversation, composer, sidebar, run card, context inspector, subagent result card, settings drawers, and activity feed from `packages/blocks/src/bots/*` into `packages/chat/src/`.
  - Export clean entrypoints in `packages/chat/package.json`:
    - `.`: `Bots`, `BotsShell`, `BotsEmpty`, `BotConversationView`
    - `./activity`: `BotActivity`
  - Move Bot UI tests (`bot-composer.test.tsx`, `workbench-data.test.ts`, and any other `bots/*.test.*` tests) into `packages/chat/src/` and verify `bun --filter @kipivo/chat test` passes.
- **Add granular subpath exports to `packages/blocks/package.json`** (and ensure every export target resolves to an existing file per `scripts/check-policy.ts`):
  - `.`: Console core (`HostProvider`, `useHost`, `ConsoleProvider`, `useConsole`, `ConsoleLayout`, `ConsoleHubLayout`, `WorkspaceShell`, `WorkspaceIndex`, `WorkspaceSwitcher`, `AccountMenu`, `ConsoleNotFound`, `Notice`, `useConsolePrefs`, `useConsoleUi`, `CommandBar`, types)
  - `./console-paths`: existing path/param helpers
  - `./console.css`: existing console stylesheet
  - `./projects`: `Projects`
  - `./tasks`: `Tasks`, `Task`
  - `./runners`: `Runners`
  - `./routines`: `WorkspaceRoutines`
  - `./files`: `FileLibrary`
  - `./integrations`: `Integrations`
  - `./plugins`: `Plugins`
  - `./settings`: `AccountSettings`
  - `./dispatch`: `PromptDispatch`, `QuickDispatch`
  - `./chat-support`: internal/shared console helpers consumed by `@kipivo/chat` (`ApprovalCard`, `RunControls`, `OpenWorktree`, `AccountProfileSelect`, `RunFlowSelect`, `useRunFlowPreference`, `SnippetChoices`, `settings-primitives`, file-selection helpers if housed in `blocks`)
- **Update `apps/web` and `apps/desktop` routes & Tailwind CSS `@source`**:
  - Add `"@kipivo/chat": "workspace:*"` (and `"@kipivo/diff": "workspace:*"` only if directly imported) to `apps/web/package.json` and `apps/desktop/package.json`.
  - Update Web and Desktop `(console)` routes to import from the specific `@kipivo/blocks/<feature>` subpath or `@kipivo/chat` / `@kipivo/chat/activity` instead of pulling everything from the `@kipivo/blocks` root barrel.
  - Add Tailwind v4 source directives to **both** `apps/web/src/app.css` and `apps/desktop/src/app.css`:
    ```css
    @source "../../../packages/diff/src";
    @source "../../../packages/chat/src";
    ```

### 2.4 Extract `@kipivo/agent-runtime` (`packages/agent-runtime`) & Rewire `apps/api`

- **Create `packages/agent-runtime/`** (`@kipivo/agent-runtime`) in the Server foundation layer (`package.json`, `tsconfig.json`):
  - Dependencies: `"@earendil-works/pi-agent-core": "catalog:"`, `"@earendil-works/pi-ai": "catalog:"`, `"@kipivo/protocol": "workspace:*"`, `"zod": "catalog:"` — **zero** `@kipivo/db`, `drizzle-orm`, `hono`, or `better-auth`.
  - Move pure/DB-free agent modules from `apps/api/src/` into `packages/agent-runtime/src/`:
    - `runtime.ts` (`BotRuntime`, `BotRuntimeError`, `subagentInput`, `botReferenceBudget`, `BotTurnHooks`, etc.)
    - `metering.ts` (pure types & helpers extracted from `apps/api/src/agent/limits.ts`: `ModelRates`, `MeteredModel`, `UsageReservation`, `hasReportedUsage`, `toolLoopGuard`)
    - `pi-tools.ts` (`makeTools`)
    - `pi-runtime.ts` (`createDefaultBotRuntime`, `providerRuntime`, parameterized via explicit runtime dependency options `{ createEndpointFetch?, onReleaseError? }` instead of importing `apps/api/src/integrations/network` or `apps/api/src/observability`)
    - `context-compiler.ts` (moved from `apps/api/src/bots/context-compiler.ts`)
    - `voice-audio.ts` (moved from `apps/api/src/agent/voice-audio.ts`)
    - `index.ts` (clean public exports)
  - Move pure unit tests into `packages/agent-runtime/src/`:
    - `pi-runtime.test.ts` (moved from `apps/api/src/agent/pi-runtime.test.ts`)
    - `context-compiler.test.ts` (moved from `apps/api/test/context-compiler.test.ts`)
    - Verify `bun --filter @kipivo/agent-runtime test` runs with **zero Postgres/Redis requirement**.
- **Rewire `apps/api`**:
  - Add `"@kipivo/agent-runtime": "workspace:*"` to `apps/api/package.json` and remove direct `@earendil-works/pi-agent-core` / `@earendil-works/pi-ai` dependencies from `apps/api/package.json` if no file in `apps/api` imports them directly.
  - Keep DB/billing/control-plane modules (`apps/api/src/agent/limits.ts`, `read-only.ts`, `transcription.ts`, `index.ts`) inside `apps/api/src/agent/`, injecting `integrationFetch` and `log` when constructing `createDefaultBotRuntime` / `providerRuntime`.
  - Re-export or update imports across `apps/api/src/bots/` (`cloud-turns.ts`, `memory.ts`, `cloud-context.ts`, etc.) to consume `@kipivo/agent-runtime`.
  - **Update `apps/api/Dockerfile`**:
    - Add `--filter @kipivo/agent-runtime` to the `bun install --production --frozen-lockfile --ignore-scripts ...` line in the `dependencies` stage so production images include `@kipivo/agent-runtime` and its Pi SDK dependencies!

## 3. Acceptance Criteria

1. [ARCHITECTURE.md](../ARCHITECTURE.md) and [architecture/monorepo-and-clients.md](../architecture/monorepo-and-clients.md) accurately document `@kipivo/diff`, `@kipivo/chat`, and `@kipivo/agent-runtime` (layers, consumers, dependency graph, and isolation rationale).
2. All three new workspace packages (`packages/diff`, `packages/chat`, `packages/agent-runtime`) exist with clean `package.json` exports, `tsconfig.json`, and passing independent `typecheck` & `test` scripts.
3. `@kipivo/blocks` exposes granular subpath exports; `apps/web` and `apps/desktop` console routes import feature subpaths and `@kipivo/chat` directly rather than pulling all console features from the `@kipivo/blocks` root barrel; both apps include Tailwind v4 `@source` lines for `packages/diff/src` and `packages/chat/src`.
4. `packages/agent-runtime` has zero `@kipivo/db`, `drizzle-orm`, `hono`, or `apps/api` imports, runs its unit tests (`pi-runtime.test.ts`, `context-compiler.test.ts`) without Postgres/Redis, and is included in `apps/api/Dockerfile`'s production install filter.
5. [.oxlintrc.json](../.oxlintrc.json) enforces all cross-package boundaries (including Mobile, Docs, and public Web route isolation) and internal `apps/api/src` layer rules with zero warnings/errors.
6. `bun install` keeps `bun.lock` consistent with zero new external npm packages added.
7. `bun run check` passes 100% green (`policy`, `format:check`, `lint`, `typecheck`, `knip`, `test`, `check-policy.test.ts`, `browser-control.test.mjs`, `cargo fmt`, `cargo clippy`, `cargo test`), and `bun --filter @kipivo/web build`, `bun --filter @kipivo/desktop build`, and `bun --filter @kipivo/api build` all succeed.
