# M4: `apps/web`, Golden Path E2E, and `apps/desktop` (Tauri 2 Thin Shell)

> Prerequisites: M3 completed with `bun run check` all green. Authoritative upstream specs: [PLAN.md](../../PLAN.md), [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md).
> **Recommended execution order**: Deliver `apps/web` first -> lock down the golden path with `tests/e2e` and wire into CI -> add `apps/api` Desktop auth increments and deliver `apps/desktop`.

## 1. Objective

Deliver the browser workbench, lock down end-to-end stability with Playwright golden-path E2E tests driven by real `kipivod` + `MockExecutor`, and then ship a lightweight native-feeling Tauri 2 desktop thin shell sharing the exact same `packages/blocks`.

## 2. Deliverables

### 2.1 `apps/web`

- React + Vite + TanStack Router.
- Minimal landing/login page (GitHub OAuth; Dev Login entry available in non-production environments).
- Browser `HostProvider` implementation (injecting browser `fetch`, cookie auth, and `visibilitychange` foreground-return refresh callback).
- Full workbench routes: project/task list, task detail page (assembling `CommandBar`, `AgentTimeline`, `DiffReviewPane`), and runner management page (displaying Redis online status, last seen time, bound projects, and one-click `runner_token` revocation).
- Ensure zero Story CSS leakage in the `apps/web` production build output.

### 2.2 `tests/e2e` (Playwright Golden Paths)

- Use **Dev Login + real `kipivod` + `MockExecutor`** (do not write a separate TS fake runner, ensuring real Rust<->TS protocol and Git worktree coverage).
- Implement 3 high-stability golden paths and wire them into `.github/workflows/ci.yml`:
  1. Log in -> enter workbench -> verify online runner and bound project are visible.
  2. Dispatch work -> receive real-time events in the timeline -> transition to `awaiting_review`.
  3. Inspect Diff and automated check results -> reject with feedback -> second child run completes -> approve -> `squash` merge completes and transitions to `merged`.

### 2.3 `apps/api` Increments (Desktop Auth and CORS)

- Implement Desktop PKCE Deep Link login endpoints (`PLAN.md` §3.3):
  - Accept `code_challenge` + `state`; after Web login completes, generate a single-use code bound to the challenge (<=60s TTL, single use, stored in `verifications`) and redirect to `kipivo://auth/callback?code=...&state=...`.
  - Provide an endpoint to exchange `code` + `code_verifier` for a bearer session.
- Configure CORS to allow Tauri origins (both development and production origins).

### 2.4 `apps/desktop` (Tauri 2 Thin Shell)

- Independent `apps/desktop/src-tauri/Cargo.toml` (excluded from root `Cargo.toml`; does not maintain a separate business SQLite database).
- Native shell capabilities:
  - Overlay titlebar, system tray (showing `kipivod` status), and global shortcuts.
  - Deep Link (`kipivo://auth/callback`) PKCE login flow storing the bearer session in the OS keychain.
  - Managed launch of local `kipivod`: on startup, probe `~/.kipivo/daemon.lock` first to reuse an existing daemon; if `~/.kipivo/credentials` does not exist yet, call `runners.register` after login to issue a `runner_token`, write `~/.kipivo/credentials` (`0600`), and then launch the daemon.
- Frontend is a pure static Vite SPA injecting the desktop `HostProvider` (Bearer auth + Tauri native capabilities) and assembling the same `packages/blocks`.

## 3. Acceptance Criteria

1. `apps/web` production build passes with zero Story CSS leakage.
2. All 3 Playwright golden-path tests in `tests/e2e` pass reliably locally and in CI.
3. `apps/desktop` frontend build passes and `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` passes.
4. Manual local end-to-end verification: Desktop login -> auto-issue credentials / launch or reuse `kipivod` -> dispatch task -> live timeline -> Diff review -> merge.
5. `bun run check` is all green.
