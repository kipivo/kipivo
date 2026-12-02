# Phase 3: Production Verification, Real-Device Acceptance, Hardening & Public Beta Plan (`R1 – R4`)

> Prerequisites: `M0 – M25` (archived under `plans/archive/`) are merged into `main`, and Railway production services are live and passing `/healthz` and `/readyz`.
> Principle: **Pause major net-new features** and focus on real-world reliability, physical-device verification, performance/security hardening, and 3-minute onboarding distribution.

---

## R1: Live Production Verification with Real Local Coding Agents

**Goal**: Exercise the full end-to-end Proof-of-Work and dual-mode Bot loops against the real production control plane and real local subscription agents without mocks.

### Checklist

1. **Production Initialization and Lockdown**
   - Register the primary account on the public origin using email + password (>= 12 chars) and verify the personal Workspace is created automatically.
   - Configure `KIPIVO_ALLOW_SIGNUP=0` (or `KIPIVO_ALLOWED_EMAILS` allowlist) on the Railway `api` service to prevent unauthorized sign-ups.
   - Optionally add GitHub OAuth credentials and verify email/password and GitHub sign-in coexist cleanly.
2. **Local `kipivod` and Desktop Integration**
   - Run `kipivo login --api <public-origin>` (Device Flow), run `kipivo link` in a test Git repository, and start `kipivo daemon`.
   - Launch Tauri Desktop, point it to the same public control-plane origin, complete Web PKCE deep-link login (`kipivo://auth/callback`), and verify daemon reuse, tray status, and global hotkeys.
3. **Real Coding Agent Acceptance (at least 3 real tasks)**
   - Create a `runner_executor` Bot bound to the local Runner and test repository, and dispatch real tasks (including at least one image/file attachment).
   - Verify: live streaming timeline → `.kipivo.toml` checks → Diff file tree and syntax highlighting → reject with feedback spawning a child run → dirty checkout / wrong-branch protection notices → one-click `squash` merge into `default_branch` with automatic worktree cleanup.
   - If BYOK keys are configured, also verify `cloud_pi` continuous chat, MCP tool approvals (`ask`), and daily/monthly spending circuit breakers.
4. **Localization, Responsive Viewports, and Keyboard Audit**
   - Verify `/en` and `/zh` `<html lang>` and SEO metadata on public pages; live EN/ZH and light/dark switching in the console; `1280px` / `1024px` / `390px` viewports and `Cmd+K` / `Escape` focus restoration.

### Exit Criteria

- All 3 real-agent tasks complete the full "dispatch → review → merge" loop; every rough edge found is fixed with regression tests.

---

## R2: Mobile Real-Device Dev Build Acceptance & 1-Week Dogfooding

**Goal**: Prove the core remote workflow—dispatching work from a phone on 5G to a local subscription agent on your computer and approving/merging via push notifications.

### Checklist

1. **Build and Install Physical-Device Builds (Android First)** (see [apps/mobile/README.md](../apps/mobile/README.md))
   - Configure `EXPO_PUBLIC_API_URL=<public-origin>` in `apps/mobile`.
   - Run `npx eas-cli init`, configure Android Firebase FCM v1 (`google-services.json`), and install a `development` or standalone `preview` APK on a real Android phone (followed by iOS & APNs).
2. **6 Mandatory Real-Device Checks**
   - **Unified Web PKCE Sign-In & Sign-Out**: Sign in via system browser → callback `kipivo-mobile://auth/callback` enters home; sign out revokes session and clears SecureStore and push tokens.
   - **Mobile Bot Creation & Attachment Dispatch**: Create a Bot (choosing default project, executor, and preferred local Runner in one flow) and dispatch a task with photo/camera/file attachments.
   - **Offline Preferred Runner Queuing**: Stop `kipivod` → dispatch from phone into `queued` → restart `kipivod` and confirm automatic pickup.
   - **Three-State Push Deep-Linking**: Tap run-completed/failed and Bot-approval pushes across foreground, background, and cold-killed states; confirm deep-linking straight to the Run detail or Bot approval card.
   - **Review & Merge Loop**: Inspect summary, checks, and file diffs on mobile; verify truncated-diff confirmation guard, one-click merge, and rejection with feedback.
   - **Budgets & Approval Modes**: Inspect usage/budgets, toggle default approval modes, and receive budget alerts on mobile.
3. **1-Week Daily Dogfooding**
   - Use Kipivo (Web + Desktop + Mobile) for real development work over 7 consecutive days, logging and fixing flaky network recovery, Mac sleep/wake reconnects, long-running agent edge cases, and UX friction.

### Exit Criteria

- All 6 real-device checks pass; zero open P0/P1 dogfooding issues and `bun run check` fully green.

---

## R3: Stress Testing and Pre-Release Security Audit

**Goal**: Eliminate large-payload jank, flaky-network regressions, and security blind spots prior to public distribution.

### Checklist

1. **Frontend Performance Audit**
   - Exercise 5,000+ line diffs, 500+ rapid streaming events, and long Bot threads across Web, Desktop, and Mobile to eliminate frame drops and memory spikes.
2. **Fault Injection and Idempotency**
   - Simulate frequent WS drops, Redis restarts, upstream LLM 429/500 timeouts, and concurrent duplicate approve/reject clicks; confirm zero lost spooled events, zero leaked budget reservations, and zero state deadlocks.
3. **Pre-Release Security Review**
   - Re-verify BYOK/integration secret redaction (zero plaintext API returns), MCP SSRF protection, file download headers (`nosniff`, `Content-Disposition`, `CSP: sandbox`), zero executable fields in `run.start`, expired file cleanup, and `category=security_audit` logs.

### Exit Criteria

- Smooth rendering under heavy load; clean automatic recovery under fault injection; full security checklist signed off.

---

## R4: Packaging, Distribution & Public Beta Launch

**Goal**: Enable external developers to install and run their first task in under 3 minutes and collect feedback from the first 20–50 real users.

### Checklist

1. **Desktop Signed Release Pipeline** (see [infra/selfhost/README.md](../infra/selfhost/README.md))
   - Configure `KIPIVO_RELEASE_REPOSITORY`, `KIPIVO_UPDATE_PUBKEY`, `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and `KIPIVO_RELEASE_TOKEN` in GitHub Actions.
   - Tag `desktop-v0.1.0` and verify macOS DMG, Windows NSIS, Linux DEB/AppImage artifacts and signed auto-update manifests install and upgrade cleanly.
2. **CLI Quick Install**
   - Publish prebuilt `kipivo` binaries to GitHub Releases with `install.sh` / Homebrew instructions for headless machines running `kipivod`.
3. **Mobile Beta Distribution**
   - Publish iOS TestFlight and Android Internal Testing builds.
4. **Public Docs and 60-Second Demo**
   - Keep root `README.md` focused on a 3-minute quick start; record a 60-second real-device demo (dispatch from phone → local AI executes → review diff & merge on phone) and open GitHub Discussions / Issues for early feedback.

### Exit Criteria

- A fresh machine installs and completes its first task in <= 3 minutes following the README; Desktop auto-update succeeds; Mobile TestFlight / Internal Testing installs cleanly.
