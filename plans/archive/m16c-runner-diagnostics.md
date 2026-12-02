# M16C: Local `kipivod` Rolling Logs & `kipivo doctor / logs` Diagnostic Commands

> **Execution Order**: Wave 1 · #3 (immediately after M16B; **recommended to execute [release-beta.md](../release-beta.md) R1–R4 real-device testing and public Beta after M16C before moving into Wave 2**).
> **Prerequisites**: M16B is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security & Boundary Guardrails**:
>
> - This milestone only touches `crates/runner` and `crates/cli`; no control-plane schema changes, no new shared packages, and no `napi-rs`.
> - Output from rolling logs, `kipivo doctor`, and `kipivo logs` **must never include `runner_token`, `Authorization` headers, plaintext environment variables, or user source code diff contents**; credentials may only display `token_prefix` or a redacted status.
> - Enforce restrictive Unix permissions on the log directory and files (`0700` directory / `0600` files) and cap total disk usage so long-running daemons cannot exhaust disk space.

## 1. Goals

Before real-device dogfooding and public Beta distribution, equip the local `kipivod` engine with persistent rolling logs and one-command diagnostics so external users can pinpoint connectivity, permission, Git remote, or ACP executor issues—or export a redacted diagnostic report—in under 10 seconds.

## 2. Deliverables (Implementation Details)

### 2.1 `crates/runner` Local Rolling Logs (`crates/runner/src/logging.rs`)

- Write key `kipivod` runtime lifecycle events (startup, single-instance lock acquisition, WS connect/reconnect/disconnect, `hello`/`welcome` protocol negotiation, Run receipt/completion/cleanup, pre-merge check failure reasons) in structured line format (UTC timestamp + level + target + message) to `~/.kipivo/logs/daemon.log` (while continuing to log to stderr in foreground mode).
- **Hard limits and rotation policy**:
  - Default per-file limit of `5 MiB`, retaining at most `5` rotated historical files (`daemon.log.1`..`daemon.log.5`, capping total disk footprint at ~`30 MiB`);
  - Allow tests to inject small thresholds and temporary directories via env vars or configuration functions to verify rotation and pruning;
  - Pass all log lines through a unified redaction filter that automatically masks patterns like `Bearer ...`, `kip_...`, or `runner_token` values so plaintext credentials never hit disk.

### 2.2 `crates/cli` New `kipivo doctor` & `kipivo logs` Commands (`crates/cli/src/`)

- **`kipivo doctor [--json]`**:
  - Run check-by-check diagnostics and print a clear PASS / WARN / FAIL summary (supporting `--json` for pasting into GitHub Issues):
    1. **Version & environment**: `kipivo` version, OS/Arch, `git --version`;
    2. **Local credentials & state**: whether `~/.kipivo/credentials` exists, whether Unix permissions are `0600`, target control-plane URL, and redacted `runner_id` (never print `runner_token`);
    3. **Daemon status**: detect whether the `kipivod` process corresponding to `~/.kipivo/daemon.lock` is running;
    4. **Control-plane connectivity**: request `<api_url>/healthz` (with a short timeout such as 3s) and report HTTP status and latency;
    5. **Bound repository health checks**: iterate over local bindings to verify each `local_path` exists, is a valid Git repository, and has a remote URL matching the recorded `repo_url`;
    6. **Available executor detection**: reuse existing executor probing logic to list detected local Coding Agent / ACP CLIs with versions or missing-tool hints.
- **`kipivo logs [--lines N] [--follow]`**:
  - Read the last `N` lines of `~/.kipivo/logs/daemon.log` (default `100`);
  - `--follow` tails newly appended lines continuously (handling log rotation/truncation and graceful `Ctrl+C` exit);
  - Display a friendly message if the log file does not exist (suggesting running `kipivo daemon` first).

### 2.3 Documentation Sync

- Add a one-line troubleshooting pointer (`kipivo doctor` / `kipivo logs`) to the root `README.md` and `infra/selfhost/README.md`.

## 3. Acceptance Criteria

1. `crates/runner` unit tests cover:
   - Automatic rotation and deletion of excess old files once the log size limit is reached (file count and byte totals remain within bounds);
   - Redaction filter asserting that `runner_token` and `Bearer` credentials never appear in persisted log files.
2. `crates/cli` unit tests cover:
   - `kipivo doctor --json` with a temporary home directory + mock HTTP `/healthz` outputs valid JSON covering credential permissions, temporary Git repo binding validation, and disconnection warnings, while **strictly excluding** any test-injected plaintext `runner_token`;
   - `kipivo logs --lines 10` reads trailing lines accurately and exits cleanly when no log file exists.
3. `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`, and `cargo test --workspace` are completely green.
4. `bun run check` is completely green.
