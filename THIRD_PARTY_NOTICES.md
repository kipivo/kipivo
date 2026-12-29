# Third-Party Notices

This repository includes code adapted or ported from the following open-source
projects.

## Alma (`yetone/alma`)

- Source: <https://github.com/yetone/alma>
- Reference commit: `83a9c6d2918cf25103777903cddd2edad1ba2ba6` (`v0.4.3191`)
- License: MIT License
- Copyright (c) 2025-2026 yetone

Ported or adapted modules:

- `crates/agent/src/recovery.rs` & `crates/agent/src/provider.rs` — Retry-After,
  quota-exhaustion, and non-retryable connection error classification adapted
  from `server-go/ai/retry.go`.
- `crates/agent/src/repeat_guard.rs` — Repeated identical tool-call guard
  adapted from `server-go/internal/turns/repeatcall.go`.
- `crates/agent/src/runaway.rs` — Streaming runaway repeating tool-argument
  detector adapted from `server-go/internal/turns/runaway.go`.
- `crates/agent/src/loop_runner.rs` & `internal/host/source_rust.go` — Per-step
  context usage tracking adapted from `server-go/internal/turns/stepusage.go`.
- `crates/agent/src/loop_runner.rs`, `crates/core/src/serve/{connection,rpc}.rs`,
  & `internal/corews/turn.go` — Mid-turn steering queue and tool-call deferral
  pattern adapted from `server-go/internal/turns/steer_interrupt_test.go`.
- `internal/command/winpath.go` & `internal/host/winpath_windows.go` — Windows
  live registry PATH refresh ported from `server-go/internal/winpath/`.
- `internal/command/winshell*.go` — Windows Git Bash / PowerShell discovery
  ported from `server-go/internal/winshell/`.
- `internal/sysproxy/` — Cross-platform system proxy resolver ported from
  `server-go/internal/sysproxy/`.
- `internal/fswatch/` — `CGO_ENABLED=0` cross-platform filesystem watcher
  ported from `server-go/internal/fswatch/`.
- `internal/trash/` — Cross-platform OS trash mover ported from
  `server-go/internal/trash/`.
- `crates/agent/src/provider.rs` — Keepalive-resistant stream idle watchdog
  adapted from `server-go/internal/turns/watchdog.go`.
- `crates/agent/src/context.rs` & `crates/agent/src/loop_runner.rs` —
  CJK-aware token estimation, output-token budget reserve, and stale
  tool-output clearing adapted from
  `server-go/internal/compaction/{tokens,toolclear}.go` and
  `server-go/internal/turns/compact_gate.go`.
- `internal/mcpclient/` — Standalone MCP client (`stdio`, `SSE`, Streamable
  HTTP) and its internal JSON/regex helpers ported from
  `server-go/internal/mcpclient/`, `server-go/internal/jsonx/`, and
  `server-go/internal/lazyre/`.
- `internal/ai/` — Stdlib-only Go AI SDK (`ai`, `provider`, `providerutils`,
  `jsjson`, `openai`, `openaicompat`, `anthropic`, `google`, `deepseek`,
  `openrouter`) ported from `server-go/ai/`.
- `internal/host/agent_guards.go` — Reasoning repetition loop detector,
  provider refused-parameter fallback, and leaked DSML markup scrubbing adapted
  from `server-go/internal/turns/{reasoningloop,refusedparams,dsml}.go`.

```text
MIT License

Copyright (c) 2025-2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
