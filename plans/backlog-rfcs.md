# Long-Term RFCs / Backlog (Evaluated After Real User Demand)

> This backlog captures evaluated feature ideas that are **not scheduled in the fixed milestone sequence** due to security isolation overhead, intrusive changes to core tables, or narrow platform/team requirements.
> **Principle**: Do not build speculatively. Once public Beta and core milestones gather clear user demand, promote one RFC at a time into a formal milestone and update [ARCHITECTURE.md](../ARCHITECTURE.md) first.

---

## RFC-1: Multi-Bot Group Chats & `@mention`

- **Motivation**: Allow `@`-mentioning multiple specialist Bots in one group thread to collaborate in parallel (e.g., Architect Bot + Frontend Bot + Test Bot).
- **Deferral rationale & prerequisites**:
  - `messages.botId` in `apps/api/src/db/schema/bots.ts` is `NOT NULL`, and all indexing and SSE topics assume single-Bot threads.
  - Rather than relaxing `messages.botId` to mix group messages, introduce dedicated `bot_groups`, `bot_group_members`, and `group_messages` tables with a dedicated `group:<id>` SSE topic.
  - Keep each Bot's private `memories` (`scope = 'bot'`) isolated; inject only Space-shared memories and explicit group context while enforcing each Bot's existing approval rules.

## RFC-2: Bot Pages (Shareable Interactive Boards) & Guest Links (Read-Only Sharing)

- **Motivation**:
  - **Bot Pages**: Let Bots publish Markdown reports or interactive HTML boards (`pages` table).
  - **Guest Links**: Generate expiring, revocable `/share/$token` read-only links to share redacted Run diffs/checks or Bot Pages with non-account teammates or clients.
- **Deferral rationale & prerequisites**:
  - **Hard security isolation bar**: Serving user/Bot-generated `html_sandbox` content on the primary app origin—even inside `iframe sandbox` without `allow-same-origin`—still exposes main-domain reputation to phishing abuse and top-level navigation risks.
  - If promoted, ship **plain Markdown reports + read-only Run Guest Links** independently first; executable `html_sandbox` pages require a separate cookieless domain (e.g., `*.kipivo-pages.example`) with strict CSP.

## RFC-3: iOS Live Activities (Dynamic Island / Lock-Screen Progress)

- **Motivation**: Display live Run phase and elapsed time on the iOS Lock Screen and Dynamic Island via an Expo Config Plugin + Swift ActivityKit Extension.
- Internal `pr-preview` builds include a foreground-only prototype. The app refreshes the Run status while active and the system advances the elapsed timer on the lock screen. [Device acceptance steps](../apps/mobile/README.md#device-acceptance-for-pr-previews)
- Production rollout and background APNs updates remain deferred until TestFlight stabilizes and iOS usage justifies maintaining push tokens and extension signing.

## RFC-4: Cross-Repository Changes (Why We Do Not Add `project_repos`)

- **Architectural conclusion**: Do not add a multi-repo `project_repos` join table under a single `Project` or `Run`, which would break the system's cleanest invariants (`1 Project = 1 Repo`, `1 Run = 1 Worktree + 1 base_sha + 1 head_sha`).
- **Recommended alternative**: Use **M17B non-blocking Subagents** so a coordinator Bot dispatches parallel child runs across single-repo Projects in the workspace, each running its own `.kipivo.toml` checks, diff review, and local merge/`keep_branch` delivery while reporting back to the parent thread.

## RFC-5: Remote Git Hosting PR / MR Delivery (GitHub PR / GitLab MR / Bitbucket / Forgejo)

- **Motivation**: Beyond local merge and `keep_branch`, support runners pushing branches to remote hosts and opening PRs/MRs for team protected-branch workflows or Cloud Sandbox runs.
- **Deferral rationale & prerequisites**:
  - Local worktree isolation and `keep_branch` already cover solo and most daily workflows without introducing GitHub App installation flows, `pushing` / `pr_opened` run states, or push-credential exchange complexity.
  - When promoted for protected branches or hosted Sandboxes, use **short-lived single-repo GitHub App installation tokens** (1-hour `contents: write` minted via `POST /api/runner/runs/:runId/git-credential`, consumed solely in-memory via `GIT_ASKPASS`, never sent over WebSockets and never exposing long-lived MCP Bearer tokens), and extend `VcsProvider` for GitLab, Bitbucket, and Forgejo as needed.
