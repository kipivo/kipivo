# Kipivo CLI

Use `kipivo ask` for a single question or `kipivo repl` for a conversation. Both start with read-only file tools. To inspect a repository without a model, use the [offline commands](#explore-project-code).

The terminal archive includes `kipivo` (`kipivo.exe` on Windows), this guide and third-party notices. The CLI links the Rust core and runs independently of the desktop app. See [platform notes](#platform-notes) for installation.

## Connect a model

Open a terminal in a project you are comfortable sharing with the selected model. It receives your prompts and the project context used to answer them.

### Local server

For a keyless, OpenAI-compatible server, replace `example` and `8080` with its model ID and port. Omit the key flags. The CLI only saves a key you supply explicitly.

```sh
kipivo provider add --name Local --model example --base-url http://127.0.0.1:8080/v1
kipivo provider list
kipivo config set --default-source Local
kipivo ask "Which files should I read first?"
```

Check that the new connection shows `"hasKey": false`. The CLI accepts HTTP only for `localhost`, `127.0.0.1` and `[::1]`. Other hosts require HTTPS and a key.

### Remote provider

Store the key in a private file outside the project. For example, if you have a DeepSeek key at the path below, use this POSIX shell command. Substitute a model ID available to your account.

```sh
kipivo provider add --name DeepSeek --model deepseek-flash \
  --base-url https://api.deepseek.com/v1 --context-window 1000000 \
  --api-key-stdin < "$HOME/.config/deepseek/key"
kipivo ask --provider DeepSeek "Which files should I read first?"
```

`--api-key-stdin` reads a single key from a pipe or redirected file. It accepts up to 4,096 printable ASCII bytes without spaces and an optional trailing LF or CRLF. It rejects an interactive terminal and cannot be combined with `--api-key`.

`provider add` no longer reads `KIPIVO_API_KEY` automatically. If a POSIX script already supplies that variable, pipe it explicitly to the intended connection. Replace the example endpoint and model before running this command.

```sh
printf '%s' "$KIPIVO_API_KEY" | kipivo provider add --name Remote --model example \
  --base-url https://example.invalid/v1 --api-key-stdin
```

Avoid passing a real key as a command argument because shell history and process listings can expose it.

Existing connections keep their saved keys. If an older build saved a key on the wrong connection, use `kipivo provider list` to check `hasKey`, remove that entry by ID and recreate it. If the key reached an unintended endpoint, replace it at the issuing service.

Keys are stored in plaintext in the profile's `providers.json`. List and save responses omit the secret. DeepSeek web search is a desktop tool. Adding a CLI model only configures chat.

### Select a connection

Use `--api` when adding a connection to choose `openai-completions` (default), `openai-responses`, `anthropic-messages` or `google-generative-ai`.

The CLI uses `--provider` when supplied, then the configured default. If neither is set, it uses the first connection in `kipivo provider list`. New entries are appended, so adding a connection leaves the current default in place.

Use `kipivo config set --default-source <id>` to pin the intended connection, especially when names repeat. Replace `<id>` with the ID from the list.

Before running `kipivo provider remove <id>` on the default, choose another default. If the old default is missing, requests can fail with `provider not found`. Use `--provider` for a single request or update the default and start a new REPL.

## Ask and follow up

```sh
kipivo ask --attach README.md "Summarize the setup steps"
git diff --stat | kipivo ask "Which parts changed?"
kipivo repl --provider Local
```

`ask` and `repl` use the current directory by default. Both resolve relative and absolute `--root` values. For `--attach`, use project-relative UTF-8 text files with forward slashes, including on Windows. Sensitive paths, symlinks and files over 2 MiB are rejected.

Review attachments and piped text before sending them. `ask` reads up to 256 KiB from standard input and marks truncation. The combined prompt, including attachment framing, is limited to 3 MiB. Answer text goes to standard output. Tool progress, undo receipts and errors go to standard error.

### Switch models during a conversation

Use `/help` for REPL commands, `/model` to list connections and `/exit` to leave. The REPL retains up to 20 successful exchanges within a 512 KiB budget that includes the system message. Incomplete replies can appear on screen but are excluded from later requests.

Switch with `/model Local` or `/model <id>`. Switching to a different connection starts a fresh conversation with writes disabled, even if you started the REPL with `--write`. Switching back also starts fresh. A failed selection leaves the current conversation and write setting intact.

The REPL keeps using the selected connection ID across turns. If another process removes it, use `/model` to select a replacement. The REPL keeps the project root and profile instructions across switches. To change those, start a separate session.

Use `/clear` to forget previous exchanges on the current connection. It leaves the write setting unchanged. Use `/write off` to return to read-only tools.

### File changes and undo

`kipivo ask --write "Update the installation notes"` and `/write on` allow immediate file changes. Each successful write prints an undo command to standard error. Turning writes off or stopping a turn leaves completed edits in place.

Run `kipivo undo <receipt>` using the same profile. Undo restores the previous text or removes a newly created file. If several writes touched one file, undo the latest first. If the file has changed since the write, inspect the conflict before retrying.

## Profiles and settings

The CLI uses `--data-dir` first, then `KIPIVO_DATA_DIR`, then `~/.kipivo/cli`. The workspace command `bun run dev:cli` defaults to `~/.kipivo/cli-dev`. Desktop profiles are separate.

Choose a **dedicated directory outside your project**. On Unix, the CLI sets that directory's permissions to `0700`, even if it already exists. The directory can hold model keys, a server token and previous file contents saved for undo. Protect backups accordingly.

Place profile options before a nested subcommand. For example, `kipivo config --data-dir "$HOME/.kipivo/cli-test" get` selects a separate profile for that command. Set `KIPIVO_DATA_DIR` when multiple commands should share it.

```sh
kipivo config get
kipivo config set --theme dark --locale zh-CN
kipivo history list
kipivo history search "SQLite"
```

Settings updates patch only the supplied fields. The profile database `kipivo.sqlite3` uses SQLite WAL and FTS5 for saved history. The history commands query explicitly saved records. CLI chats stay in memory by default, so an empty history after a REPL session is expected.

## Local core service

Start a loopback server in one terminal. Omitting `--port` lets the OS assign a port. With `--ready-stdout`, the startup message includes the actual port.

```sh
kipivo serve --port 4864 --ready-stdout
```

In a second terminal, use the same profile and port.

```sh
kipivo health --port 4864
kipivo rpc --port 4864 hello
kipivo ask --port 4864 "Inspect the project structure"
kipivo repl --port 4864
```

`health` checks liveness only. If it succeeds but `rpc` fails, compare the two terminals' profile paths. WebSocket requests require the profile's private `serve-token`. The server checks the local Host header and rejects browser Origin headers.

Launchers can use `--exit-on-stdin-eof` to tie server lifetime to the parent. A failed remote turn is never automatically resubmitted.

### Tasks and routines

The CLI service persists task records and routine definitions. It has no execution worker. To run a scheduled job, create and approve it in the desktop app's separate queue.

```sh
kipivo tasks --port 4864 create --title "Audit" --prompt "Summarize changes" --project . --request-id audit-1
kipivo tasks --port 4864 list
kipivo routines --port 4864 create --title "Morning check" --prompt "Check status" --schedule "0 9 * * 1-5" --timezone UTC
kipivo routines --port 4864 list
```

### Recover a request

Use the same request ID and payload to recover a task creation after a disconnect. Give a new task a fresh request ID. To cancel a task, read its current ID and revision from the list and run `kipivo tasks --port 4864 cancel <id> --expected-revision <revision>`. Refresh the list on a conflict. Inspect the actual file before repeating a write whose response was lost.

## Explore project code

These commands run offline and require an **absolute** `--root`. For Git commands, select the directory containing `.git`. Using `--root .` or a subdirectory can produce `repository unavailable` even in a valid checkout.

From the root of a Kipivo checkout, use the following in a POSIX shell. For another project, substitute its own source file and directory in the last two commands.

```sh
kipivo git-summary --root "$PWD"
kipivo git-status --root "$PWD"
kipivo git-log --root "$PWD"
kipivo outline --root "$PWD" crates/core/src/serve/mod.rs
kipivo map --root "$PWD" --path crates/agent
```

In PowerShell, use the filesystem path of the current directory.

```powershell
$project = (Get-Location).Path
kipivo git-summary --root "$project"
kipivo git-status --root "$project"
kipivo git-log --root "$project"
kipivo outline --root "$project" crates/core/src/serve/mod.rs
kipivo map --root "$project" --path crates/agent
```

## Platform notes

Download one terminal archive and its matching `.sha256` file into an empty directory. Verify the checksum before extracting. Add the extracted directory containing the executable to your `PATH` and run `kipivo --version`.

### Run on Linux

Choose `linux-x64` or `linux-arm64`. Check `getconf GNU_LIBC_VERSION` for glibc 2.34 or newer.

```sh
sha256sum -c kipivo-*.tar.gz.sha256 && tar -xzf kipivo-*.tar.gz
```

### Run on macOS

Use `darwin-arm64` for Apple silicon. The tag workflow currently builds macOS archives on Apple silicon. On Intel, [build from source](#build-from-source) to produce a `darwin-x64` archive.

```sh
shasum -a 256 -c kipivo-*.tar.gz.sha256 && tar -xzf kipivo-*.tar.gz
```

### Run on Windows

Choose the `windows-x64.zip` archive. In PowerShell, compare the SHA-256 hash with the first field of the matching checksum file. Extract only if they match.

```powershell
$zip = Get-Item .\kipivo-*-windows-x64.zip
$expected = (Get-Content -LiteralPath "$($zip.FullName).sha256" -Raw).Split(" ")[0]
if ((Get-FileHash -LiteralPath $zip.FullName -Algorithm SHA256).Hash -ne $expected) {
    throw "Kipivo archive checksum mismatch"
}
Expand-Archive -LiteralPath $zip.FullName -DestinationPath .
```

From the extracted directory, run `.\kipivo.exe --version` before adding the directory to `PATH`.

## Build from source

From the repository root, use Rust 1.101 or newer with Cargo. Packaging and workspace commands also require the pinned Bun and Node.js 24 toolchains and `bun install --frozen-lockfile`.

```sh
cargo test --locked -p kipivo-cli
cargo build --release --locked -p kipivo-cli
bun run dev:cli --help
bun run cli terminal test
bun run build:cli
```

Cargo builds `kipivo-cli`. Packaging renames the executable to `kipivo`, verifies the extracted program in a path containing spaces and writes the archive and SHA-256 file under `crates/cli/dist/`. Linux release jobs build on Rocky Linux 9 and check the archive's version requirements with `readelf`. On a newer libc, use `bun run cli terminal test` to exercise the native program.

### Check long conversations

Run `bun run cli terminal test --turns 2400` to exercise both local and WebSocket REPL sessions in disposable profiles. A loopback fixture sends 32 KiB replies. The test checks retained history on each request, injects incomplete streams, clears the conversation halfway through and rejects unexpected replays. The option accepts 40 to 10,000 turns per transport. Linux CI runs 64.

The output includes maximum request bytes and sampled client and server RSS in KiB on Linux and macOS. Windows runs the functional checks without RSS sampling. Compare steady-state samples from the same platform. The test checks history bounds independently of allocator behavior and never prints conversation data.
