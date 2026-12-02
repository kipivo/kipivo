# M2: Rust Local Engine (`crates/runner`) and CLI (`crates/cli`)

> Prerequisites: M1 completed with `bun run check` all green. Authoritative upstream specs: [PLAN.md](../../PLAN.md), [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md).
> **Scope boundary**: This milestone covers `crates/runner`, `crates/cli`, and `scripts/smoke-runner.ts` only; **out of scope**: frontend packages and desktop app; model/agent vendor names are only allowed inside executor adapter modules.

## 1. Objective

Deliver a standalone static binary `kipivo` (CLI + resident daemon `kipivod`) completing the full headless loop — "Device Flow login -> bind local repo -> WS reverse connection -> isolated worktree execution -> `.kipivo.toml` checks & diff reporting -> rejected child run iteration -> `squash` merge" — and wire the smoke test script into CI.

## 2. Deliverables

### 2.1 `crates/runner`

- **Coding style**: Follow `AGENTS.md` — prefer `String`, `Arc`, and `.clone()` in business code to avoid overly complex lifetimes.
- **Cross-language contract types and tests**:
  - Define Rust WS message types strictly aligned with `packages/protocol` (`protocol_version: 1`).
  - Add `cargo test` unit tests reading `packages/protocol/fixtures/ws-messages.json` to perform bidirectional `serde_json` deserialization and re-serialization contract checks.
- **Single-instance lock and local config**:
  - `~/.kipivo/daemon.lock` enforces a single daemon instance per machine.
  - `~/.kipivo/credentials` (mode `0600`) stores `runner_token` and API URL.
  - `~/.kipivo/config.toml` stores `local_path`, `repo_url`, and `default_branch` keyed by `project_id`.
  - Before execution, verify `local_path` exists and its git remote matches `projects.repo_url`; otherwise refuse execution and report `failed(binding_invalid)`.
- **Git worktree and merge engine**:
  - Always create worktrees under `~/.kipivo/worktrees/<project_id>/<run_id>`, never inside the user's repository directory.
  - Support creating an isolated branch and worktree from `default_branch` or a parent run's `parent_head_sha`.
  - Automatically clean up worktrees (keeping branches) on terminal states (`merged` / `rejected` / `failed` / `cancelled`, or terminal lists reported in `welcome`).
  - Always generate the Diff Artifact as a Unified Diff based on `git merge-base default_branch head_sha` (including rejected child runs) so what is reviewed matches what gets merged.
  - Implement `squash` merge only: verify `head_sha` matches, the main checkout working tree is clean, and it is on `default_branch` (otherwise report `checkout_dirty` / `not_on_default_branch`); on conflict, abort, restore clean state, and return `merge_conflict`; on success, return `merge.succeeded{merged_sha}`.
- **Check execution and security boundary**:
  - Read `[checks]` from `.kipivo.toml` at the repo root at `base_sha`, never from the worktree working tree (prevents the executor from tampering with check configs).
  - Apply timeouts (killing the entire process group on timeout) and output truncation to both individual runs and individual checks. Prefer crates with safe APIs for process-group management so `unsafe_code = "forbid"` stays intact. If direct syscall invocation is genuinely required, relax the workspace lint to `deny` and permit `unsafe` only in a minimal adapter layer documented with `SAFETY` comments.
  - Pass an allowlisted set of environment variables to executor and check processes; never pass `runner_token`.
- **`AgentExecutor` abstraction**:
  - Define the `AgentExecutor` trait (reserved for future extensions).
  - Implement one deterministic `MockExecutor` (performs predictable file edits and emits structured events based on `prompt` / `feedback`, used by smoke tests and M4 E2E).
  - Implement one real external Coding Agent CLI adapter (advertised via capability probing in `hello.capabilities.executors`).
- **WS client and event spool**:
  - Automatic reconnection (exponential backoff) and `ping / pong` heartbeats.
  - Send `hello` as the first frame (including `capabilities` and `active_runs[{run_id, last_acked_seq}]`); handle `welcome` resume and terminal cleanup.
  - Append events to local spool `~/.kipivo/runs/<run_id>/events.jsonl` first, batch-send `events` every 100ms or 20 events, prune acknowledged records upon receiving `ack(seq)`, and replay from `last_acked_seq + 1` on reconnect.
  - Before sending `run.finished{ok}`, upload both `diff` and `checks` artifacts. Report `diff` with `content: ""` when there are zero changes, and `checks` with `content: "[]"` when `.kipivo.toml` is absent or has no checks configured. The API accepts a successful finish message only after both artifacts are persisted.
  - Keep `run.start` / `run.cancel` / `run.merge` commands idempotent per `run_id`.

### 2.2 `crates/cli`

- Single binary named `kipivo`:
  - `kipivo login`: runs Device Flow, guides browser confirmation, registers the runner, and writes `~/.kipivo/credentials` (`0600`).
  - `kipivo link`: run inside a local git repo; reads the git remote and default branch, calls `binding.link({ repoUrl, defaultBranch, localPath })` with the runner token to match or create the project, then updates local config with the returned `project.id`, `project.repoUrl`, and `project.defaultBranch`.
  - `kipivo daemon`: runs `kipivod` in foreground/resident mode (supports `--executor mock` or env flag for testing).
  - `kipivo status`: displays login status, daemon status, and bound projects.

### 2.3 End-to-End Smoke Script and CI

- `scripts/smoke-runner.ts`:
  - Initializes a temporary git repository (including `.kipivo.toml`), obtains a session via Dev Login, and issues a runner token.
  - Starts the real `kipivo daemon` (`MockExecutor`) and executes `kipivo link`.
  - Creates a task and triggers a run -> verifies event stream and Diff/check artifacts are persisted -> rejects with feedback -> child run completes -> approves merge -> verifies changes are `squash`-merged into the temp repo's `default_branch` and the worktree is cleaned up.
- Wire `scripts/smoke-runner.ts` into `.github/workflows/ci.yml`.

## 3. Acceptance Criteria

1. `cargo test --workspace` passes (including cross-language `fixtures/ws-messages.json` bidirectional tests, temporary git repo Worktree/Diff/Squash/conflict integration tests, and spool resume unit tests).
2. `cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --all -- --check` pass.
3. `bun run scripts/smoke-runner.ts` passes reliably on the first try both locally and in CI.
4. `bun run check` is all green.
