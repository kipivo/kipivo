# M9: Persistent Cloud Sandbox Computer and Browser Human Takeover

> Prerequisites: M8 merged into `main` with `bun run check` all green.

## 1. Objective

Activate the reserved `runners.kind = 'sandbox'` mode in the data model to provide Bots with a 24/7 persistent cloud computer (Shell + Browser), allowing users to dispatch work from Mobile/IM and run scheduled checks even when their local machine is offline, while safely taking over the browser screen whenever login, CAPTCHA, or payment flows appear.

## 2. Deliverables

### 2.1 Cloud Sandbox Node (`infra/sandbox/` + `crates/runner`)

- Provide a standard container image (`infra/sandbox/Dockerfile`) bundling the `kipivo` binary, Git, common runtimes, and a controlled headless/visual browser environment that reverse-connects to `apps/api` over the same `/ws/runner` protocol and reports `kind: 'sandbox'`.
- Add a provider-neutral `SandboxProvider` interface in `apps/api` (implementing a local Docker adapter first for dev/test, with room for E2B / Fly Machines and other cloud providers):
  - Supports on-demand lazy startup, idle suspension, and persistent workspace volumes;
  - Distinguishes shared workspaces (Team Computer) from private isolated environments (Private Computer).

### 2.2 Live Browser Screen View and Human Takeover

- When a Bot encounters a login, CAPTCHA, Passkey, or payment screen in the cloud browser, emit a non-blocking `kind: 'human_takeover'` approval/help card and send a mobile push notification.
- When the user opens the live screen stream to take control, a single-writer lease blocks concurrent Bot interaction with the screen; once the user clicks "Return Control" or the lease expires due to inactivity, the Bot re-observes the current page state before resuming execution.

## 3. Acceptance Criteria

1. Pass a headless smoke test with the local Docker `SandboxProvider`: lazy-start a `sandbox` runner -> WS reverse-connect online -> dispatch work and report Diff/checks -> suspend when idle.
2. Unit tests cover screen-takeover lease mutual exclusion (rejecting Bot actions during human takeover) and automatic lease return on timeout.
3. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are all green.
