# Desktop agent runtime

## Choose a runtime

A saved model connection runs through [the Rust session adapter](../../internal/host/source_rust.go). The connection selects a provider protocol and model. The desktop bundles one helper, `kipivo-core`. Codex CLI, Pi CLI and ACP are separately installed external programs with their own process and permission rules.

Go owns the project identity, capabilities and session lifetime. Rust owns the model loop. The WebView receives public text, step status and usage through the generated bindings. Credentials, private provider continuations, tool arguments and raw responses stay out of UI events.

## Follow one built-in turn

1. The [turn manager](../../internal/host/turn_manager.go) checks the workspace revision, reserves a run ID and registers cancellation before requesting native consent.
2. The adapter resolves the current provider and approved fallbacks. It snapshots successful history and appends the pending prompt to a private request. The [Go tool catalog](../../internal/host/native_catalog.go) supplies the permitted callback schemas for that turn.
3. [The launcher](../../internal/corews/launcher.go) supervises `kipivo-core serve`. [The client](../../internal/corews/client.go) negotiates protocol 2 on an authenticated loopback WebSocket. The connection owns its active run IDs and reverse-call IDs.
4. The [Rust loop](../../crates/agent/src/loop_runner.rs) applies context limits, masks recognized secrets and streams a provider response. [Request encoding](../../crates/agent/src/provider/request.rs) and [event decoding](../../crates/agent/src/provider/response.rs) handle OpenAI Chat, OpenAI Responses, Anthropic Messages and Google Gemini. The SSE decoder accepts split frames and requires a protocol-specific end marker. A truncated call cannot execute a tool.
5. Rust validates the tool batch before running it. It performs project reads directly or sends a callback to the owning Go turn. The [client](../../internal/corews/turn.go) serializes callback execution and public events for that turn. An overflowing consumer cancels its own run. Other RPCs, stop requests and provider probes have separate paths.
6. On successful completion, the adapter commits the question and final answer together. It retains at most 20 complete exchanges within a 512 KiB session budget. The active system instructions count toward that budget. A failed or interrupted turn never becomes the next question's context.

The core limits individual SSE events to 4 MiB, the stream to 16 MiB and generated text and reasoning to bounded buffers. A response can request up to 32 tool calls. Compaction preserves the last question and complete tool batches. The encoded context has an 8 MiB ceiling. Provider HTTP redirects are disabled. The connection timeout is 20 seconds and the idle read timeout is 120 seconds.

Recovery is limited to eligible failures before streaming output. When a fallback succeeds, later calls in that turn continue with it. Provider-specific thinking content is removed before changing providers. For an official DeepSeek Chat connection with thinking enabled, the adapter can retain the final continuation in bounded live memory. The WebView and saved history receive only public answer text.

## Where tools run

| Tool                                          | Execution and authority                                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files`, `search`, `read_file`, `git_summary` | [Rust project tools](../../crates/core/src/serve/turn.rs) use the selected project root and shared path exclusions.                                                             |
| `write_file`, `edit`                          | Go checks the turn's write grant and current file state. Multiple desktop edits share the turn's undo batch. The separate CLI write tool uses Rust storage and SQLite receipts. |
| `propose_task`                                | Go validates one editable draft. Scheduling or starting a task requires separate user confirmation.                                                                             |
| `browser`                                     | Go checks the approved browser grant and uses an isolated browser when available.                                                                                               |
| `web_search`                                  | Go selects the account or eligible model credential, sends a bounded public query and marks returned sources as untrusted.                                                      |
| `lookup_command`                              | Go checks file metadata for one or more programs (up to 8) named in the user's current question. The result contains no absolute path.                                          |

### Local command lookup

In a foreground chat with a built-in model, a question such as `which pe` can use [the host lookup](../../internal/host/command_lookup.go) in any file permission mode. The host checks the name against the current question before examining the filesystem. Attached files, prior turns and tool output cannot supply additional names. Paths, flags and command lines are rejected.

The desktop uses its shared `internal/command` resolver to check absolute entries in its filtered `PATH`, optional user-configured local search folders, and common installation directories (such as `~/.local/bin`, `~/.bun/bin`, `~/.cargo/bin`, and `~/go/bin`). It checks regular files with an execute bit on macOS and resolves `PATHEXT` entries (defaulting to `.com`, `.exe`, `.bat`, and `.cmd`) on Windows. A match reports the entry with a fixed home-relative alias or a generic location (`PATH`, `custom`, or `desktop`). The host never returns the full search path or a symlink target. A miss covers only these locations. The desktop does not load shell startup files, resolve shell aliases, execute the program or check its version.

### DeepSeek web search

The active connection's search switch controls both account and direct search. It is enabled by default. Starting the desktop with `WEB_SEARCH_ENABLED=false` disables both routes and account key management without overwriting saved preferences. The host offers the tool only in a foreground desktop turn with a valid account session or an eligible direct connection. Project search and web search have distinct activity kinds. The system instruction includes today's date and asks the model to use web search for current public information, cite source URLs and disclose stale or missing results.

- A signed-in request first goes to the authenticated desktop API. Only a `409` with `NOT_CONFIGURED` permits direct fallback. Authentication failures, timeouts, rate limits and other failures stop that lookup.
- Before each lookup from a local profile, the [host](../../internal/host/web_search.go) requests `GET /api/capabilities` from the configured site without a query, cookie, bearer or model key. It requires HTTP 200 and `webSearch: true` within three seconds and 16 KiB. Redirects, unavailable sites and missing or invalid responses stop the lookup. An unverified account cannot fall back to guest search. Ordinary model turns skip this check. For development, start `bun run dev:web`.
- A local profile with this permission can use the primary official HTTPS connection at `api.deepseek.com`. Display names, proxies and fallback profile keys do not select the credential. The [direct client](../../internal/host/deepseek_search.go) sends a query, result count and `need_content: false` to [DeepSeek Search](https://api-docs.deepseek.com/api/search/). It omits account tokens, the original prompt and extra arguments.
- Direct search can incur [charges](https://api-docs.deepseek.com/guides/search/). The host limits it to four requests per turn, 20 seconds per request, eight results and a 512 KiB response. The profile projection reports availability without exposing a key. Disable search in the model connection editor to prevent both routes.

After a successful web search, the transcript shows the host of each HTTP or HTTPS citation in the answer and lets the user copy the full URL. Model-provided links remain untrusted. The WebView does not navigate to them or load remote images.

## Keep identifiers separate

| Identifier                      | Lifetime and purpose                                                          |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `State.revision`                | Workspace revision checked at admission and commit.                           |
| `TurnEvent.runId`               | Host-issued ID targeting one foreground attempt, including approval and stop. |
| Core `run_id`                   | One active Rust turn on a particular WebSocket.                               |
| RPC request and broker call IDs | Correlate independent request replies and reverse calls on that connection.   |
| `Event.sequence`                | Identifies one public step through running and completed updates.             |
| External agent session IDs      | Belong to the selected program and remain scoped to its session.              |

The [turn stream](../../apps/desktop/src/app/turn-stream.ts) accepts the ID from the first `started` event. It ignores updates for other IDs and removes the ID before updating the pending reply. A stop requested before `started` waits for that ID. The stream publishes the first nonempty token immediately and batches later text until the next animation frame. Steps and normal completion flush pending text in order. Changing chats or accounts cancels that frame, discards pending text and ignores late events and stop acknowledgements. A failed first delivery prevents approval and worker launch.

## When a turn stops

| Observation                | What happened                                                                                                       | What survives                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The draft comes back       | Validation, initial approval or session preparation failed before execution.                                        | The controller restores the input. No exchange was appended.                                                                                                                                |
| A reply ends with an error | Execution started and then failed, timed out or stopped.                                                            | Go can commit the partial text and steps with an error. The built-in session retains its previous successful pairs. Completed file writes remain on disk.                                   |
| Stop returns `true`        | The active turn accepted its first matching cancellation before its outcome was sealed.                             | Wait for the original turn to settle. A late approval cannot start the cancelled operation.                                                                                                 |
| A worker disappears        | [Process cleanup](../../internal/host/source_child.go) closes the session. The next request can start a new worker. | [`withHistory`](../../internal/host/workspace_conversation.go) can quote a bounded selection of successful visible exchanges. Failed requests are never automatically replayed by the host. |

A live session retains bounded context. A fresh session can recover successful visible exchanges only. Switching projects, chats or sources clears grants and disconnects the old session. [Saved history](./architecture.md#persistence-and-isolation) is optional and restored external chats are disconnected.

### External sessions

A local tools scan reads the filesystem without starting a session. Settings navigation remains available during the scan. Changing an executable or moving a recognized ACP adapter requires confirmation before the new location can be used. A different adapter cannot inherit a saved connection.

Go launches the approved executable directly and speaks its protocol over standard input and output. The executable selects its own interpreter. A Pi launcher that uses Bun must forward the RPC arguments unchanged and support TypeScript extensions. A launcher that uses Node still needs Node on the machine. The built-in assistant uses the bundled `kipivo-core` helper independently of these external programs.

- [Codex](../../internal/host/source_codex.go) runs one child per prompt. A thread becomes resumable only after the [stream](../../internal/agent/codex.go) completes and the child exits successfully.
- [Pi CLI](../../internal/host/source_pi_cli.go) runs a separate RPC program. The [stream reader](../../internal/agent/pi_cli.go) waits for a matching acknowledgement and `agent_settled` across retries. The built-in kernel is outside this path.
- [ACP](../../internal/host/acp.go) reuses a connection. [Notifications](../../internal/host/acp_events.go), [permission decisions](../../internal/host/acp_permissions.go), [file requests](../../internal/host/acp_files.go) and [new commands](../../internal/host/acp_terminal.go) belong to a live prompt. Writes and sandboxed commands require individual native approval. The external program itself runs as the local user. [ACP terminal output](../../internal/host/acp_terminal.go) uses a fixed-size byte ring allocated on first output. The default limit is 64 KiB and the maximum is 1 MiB per command. Polling exposes complete UTF-8 characters and leaves split characters available to the next write. Interactive workbench PTYs have independent lifetimes.

#### Running a local Pi CLI with Bun on macOS

If your Pi executable uses a Node shebang, you can select a dedicated launcher under **Settings → Local tools** or set `PI_BIN` to its absolute path before starting the app. Use a file outside the project and replace both paths below with trusted absolute paths. Find Pi's JavaScript entry in the installed package's `bin.pi` field.

```sh
#!/bin/sh
exec /absolute/path/to/bun --no-env-file --no-install /absolute/path/to/pi/dist/bundle/cli.js "$@"
```

Make the launcher executable. `exec` replaces the shell, so no forwarding process stays alive. Approval applies to the launcher. Check the interpreter and Pi installation it references when upgrading. The [Pi contract test](../../apps/desktop/pi_cli_contract_test.go) checks read-only access and granted writes and edits against a local model.

### Background tasks

The [desktop service](../../internal/host/task_service.go) starts a fresh Rust session using only the task's approved provider. Background turns omit fallback connections, the foreground conversation, browser, web search, local command lookup, task proposals and interactive shells. Ordinary tasks stay read-only even when a foreground chat has write access.

The foreground assistant may send one `propose_task` request per turn. The [host](../../internal/host/task_draft.go) validates a closed set of date, schedule and instruction fields. The `task-draft` event is live only. A stopped or failed turn discards the suggestion. The [local parser](../../apps/desktop/src/app/task-draft.ts) can also construct a draft without a model request. Both paths lead to the same editable form and native confirmation. An explicit `/schedule` or `/计划` command with attachments or an unverified session stays local until the user resolves it.

Only the user can authorize execution after sign-out or exit. The host shows this choice and possible charges in the system dialog. New tasks, retries, templates and suggestions start without that permission. A routine carries its saved choice into each run. See [session ownership](./architecture.md#persistence-and-isolation).

A [recurring run](../../internal/host/routine_queue.go) starts with a fresh read-only worker and a checked model ID. Go passes the approved time zone, local run time and original due time for relative dates. The service advances the deadline in the claim transaction before contacting a model. Resuming an individual plan computes a new future deadline. A profile-wide stop preserves its existing deadlines and missed-run rules.

[Worktree tasks](../../internal/host/worktree.go) pin the approved commit and use a new local branch. The [worker](../../internal/host/task_worker.go) claims the task before provisioning. It reserves the folder and stores its identity before running Git. After verification it starts the built-in assistant with text writes confined to that checkout. Broker calls recheck the checkout before dispatch. Go independently checks the checkout and expected file hash before publishing a write. The host saves a private path and digest for up to 128 newly created files per task so review can include ignored outputs without exposing unrelated ignored files. No grant is added to a chat. Completion moves the task to review. Canceled or failed tasks keep partial changes. Recovery never resubmits a potentially billed request. Retrying requires fresh consent and a new checkout.

## Verify the boundaries

- [Provider fixtures](../../crates/agent/src/provider/tests.rs) cover fragmented streaming, completion markers, tool arguments and continuation handling. [Loop tests](../../crates/agent/src/loop_runner.rs) cover cancellation, recovery and tool ordering.
- [Go-to-core tests](../../internal/corews/turn_test.go) exercise a real helper with local fixture endpoints. [Reconnect tests](../../internal/corews/reconnect_test.go) check which operations can be replayed.
- [Search fixtures](../../internal/host/deepseek_search_test.go) exercise a multi-turn weather lookup from a local profile and account precedence without spending provider credit.
- The [WebView search workflow](../../apps/desktop/search_e2e_test.go) verifies the account route, distinct activity labels, citation copying and narrow-window scrolling with local fixtures.
- [Native desktop tests](../../apps/desktop/workbench_e2e_test.go) check visible controls. [Packaged service tests](../../internal/host/packaged_test.go) use the extracted build, temporary profiles and local model fixtures.

Run `bun run check:all`, `bun run --filter desktop test:e2e` and the [release checks](./releases.md).
