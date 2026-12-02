# M5: `apps/mobile` (Expo) and Push Notifications

> Prerequisites: M4 completed with `bun run check` all green. Authoritative upstream specs: [PLAN.md](../../PLAN.md), [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md).
> **Scope boundary**: `apps/mobile` reuses `protocol` / `client` / `i18n` and **must never depend on `packages/ui` or `packages/blocks`**; push delivery failures are logged only, with no standalone job queue introduced.

## 1. Objective

Deliver a native mobile experience focused on "dispatch tasks, receive notifications, inspect summaries/Diffs, and one-tap approve/reject", while adding Expo Push status notifications in `apps/api`.

## 2. Deliverables

### 2.1 `apps/api` Increments (Push Notifications)

- Add the 9th business table `push_tokens` (`id`, `user_id`, `platform`, `token`, `created_at`, application-generated UUIDv7) and its Drizzle migration.
- Add oRPC procedures to register and unregister the current user's `push_token` (idempotent upsert).
- When `transitionRun()` transitions a run into `awaiting_review` or `failed`, call the Expo Push API directly to notify the user's registered devices (carrying `task_id` / `run_id` deep-link payloads); log structured errors on failure without blocking state transitions or introducing a task queue.
- Add unit tests covering `push_tokens` registration and push triggering (mocked HTTP).

### 2.2 `apps/mobile`

- Pin a stable Expo SDK version and configure Metro to resolve monorepo JIT source packages (`packages/protocol`, `packages/client`, `packages/i18n`) cleanly.
- Routing and authentication:
  - Expo Router.
  - `@better-auth/expo` browser login + deep-link callback, storing session credentials in `expo-secure-store`.
- Data and real-time sync:
  - Reuse `packages/client`, injecting `expo/fetch` and Bearer auth over the unified fetch-stream SSE invalidation listener; automatically refresh active queries when the app returns to the foreground (`AppState`).
- Theming and UI:
  - Minimal local `theme.ts` (using native system semantic colors + brand primary/status colors).
  - Progressively adopt `@expo/ui` native controls on iOS (forms, approval buttons, etc.) with stable React Native component fallbacks.
- Core screens:
  - Project / task list (including online runner status).
  - Task / run detail screen: real-time step progress, automated check badges, Diff summary, and per-file change view.
  - One-tap approve (bound to `head_sha`, with confirmation modal when Diff is truncated) and reject with feedback.
  - Push notification permission prompt, `push_token` registration, and tapping a notification to navigate directly to the corresponding Run detail screen.

## 3. Acceptance Criteria

1. `apps/mobile` passes TypeScript typecheck and `npx expo-doctor`, with confirmation that neither `packages/ui` nor `packages/blocks` is imported.
2. Push-related unit tests in `apps/api` pass.
3. Manual verification on a real device (dev build): dispatch or trigger a run -> receive push notification -> tap to open the Run -> inspect Diff summary and approve in one tap.
4. Full-repository `bun run check` is all green.
