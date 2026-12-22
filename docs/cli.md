# Kipivo CLI

Use the built-in agent in a terminal without a desktop session or a Kipivo account. Interactive chat runs in the current process. An optional local service runs independent read-only tasks after the terminal closes. The model endpoint needs to be reachable from this machine.

## Run on Linux

Choose the archive for your CPU. The x64 and ARM64 archives target glibc Linux. Each includes its own Node.js runtime, a launcher and dependency notices. Extract the whole directory. For example, on ARM64 run the following commands from the directory containing the archive.

```sh
tar -xzf kipivo-linux-arm64.tar.gz
./kipivo-linux-arm64/kipivo --help
```

Use the path to the launcher in place of `kipivo` below, or add the extracted directory to your PATH.

## Connect a model

Run `kipivo models` to list saved OpenAI-compatible connections. The desktop and CLI share the same provider file for the same OS user and profile. To add a local model, replace the example model ID with an installed model served by your endpoint.

```sh
kipivo models add --name Local --model qwen3:8b --base-url http://127.0.0.1:11434/v1
kipivo models
```

Remote endpoints require HTTPS and a key. If your secret manager supplies a key in a shell variable, pipe it into the command. The CLI refuses to read a key from an interactive terminal. Keep credentials out of arguments, URLs and shell history.

```sh
printf '%s' "$MODEL_API_KEY" | kipivo models add --name DeepSeek --model deepseek-chat --base-url https://api.deepseek.com/v1 --key-stdin
```

Set `--context-window` to the model's token capacity. The default is 32768 and the accepted range is 8192 to 2000000. Adding a connection makes it the first entry, marked with `*`. Use `kipivo models remove --id ID` to remove a saved connection, including its key, from both clients. Add a replacement before removing the previous entry.

The production profile uses `~/.kipivo/providers.json`. The development profile uses `~/.kipivo-dev/providers.json`. The files contain **plaintext keys** and are created with mode `0600` on Unix. Account switching does not change these settings. Append `--profile dev` or `--profile prod` to choose explicitly. A missing file never causes a fallback to the other profile.

## Ask about a project

Choose a folder you trust. Messages and content read from that folder may be sent to the selected endpoint. The built-in agent has directory listing and text reading tools. It cannot write project files or run shell commands through this interface. Avoid selecting folders that contain sensitive data.

```sh
kipivo chat --project . --model Local
printf '%s\n' 'Which file starts this project?' | kipivo chat --project . --model Local
```

The model selector accepts a connection ID, a unique name or a unique model ID. Omit it to use the first connection. When names overlap, copy the connection ID from `kipivo models`.

In a terminal, enter one question per line. Each turn can use the preceding messages. **Ctrl+C** stops a reply and keeps completed turns. At the prompt, **Ctrl+C** exits. The model may summarize older context automatically.

| Command    | Action                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------ |
| `/usage`   | Show token usage, context window and compaction count. A tilde indicates an estimate.      |
| `/compact` | Ask the current model to summarize completed turns. This uses an additional model request. |
| `/new`     | Reset conversation context while keeping the same project and connection.                  |
| `/help`    | Show the interactive commands.                                                             |
| `/exit`    | End the session.                                                                           |

A pipe supplies one question, which can span multiple lines. Questions are limited to 16000 Unicode code points. Only the final answer goes to standard output on success. Diagnostics go to standard error. Exit status is 0 for success, 1 for an operation failure, 2 for invalid input and 130 for an interrupted request. Conversation state lives in this process and stays separate from desktop chat history.

## Run a background task

Submit a standalone instruction on stdin. The selected model can read the project. The task excludes attachments, prior messages and chat permissions. Submitting starts the local service if necessary and prints the task ID. You can close the terminal after submission.

```sh
id=$(printf '%s\n' 'Summarize how this project starts.' | kipivo tasks add --project . --model Local --title 'Startup review')
kipivo tasks list
kipivo tasks show --id "$id"
kipivo tasks wait --id "$id"
```

`chat --background` uses the same submission path. Pass `--at` with a future ISO date and time including the offset, such as `2030-04-18T09:00:00+08:00`, to schedule one run. A task that becomes due while the service is offline becomes eligible at the next start. To make a submission repeatable after a lost connection, choose a UUID before sending it and pass it with `--id`. Reuse that ID only with the same request. A removed ID stays retired.

- `tasks list` prints metadata. `tasks show` adds the final answer if one exists. `tasks wait` prints the answer on success and exits with status 1 for an interrupted, failed or canceled task. Exiting the waiter leaves the task alone.
- `tasks cancel --id ID` stops queued or running work. `tasks retry --id ID` sends a new request for a failed or interrupted task. A previous request may already have consumed model quota.
- `tasks remove --id ID` deletes a finished task and its result. Cancel active work first. Each workspace holds up to 100 tasks.

The CLI uses the **guest** queue, also visible in the signed-out desktop app. Signed-in desktop accounts have separate queues. The service saves the project path, instruction and result in plaintext under `~/.kipivo/tasks-v1/` or `~/.kipivo-dev/tasks-v1/`. The choice to save chat history has no effect on background tasks. Avoid secrets in task names and instructions. Results may contain project content.

### Manage the service

```sh
kipivo service start
kipivo service status
kipivo service stop
```

Each profile has one local worker. A normal stop interrupts an active request, preserves queued work and leaves the service stopped until you start it or submit a task. The service refuses to stop if another workspace has pending work. To leave queued tasks paused after a crash, run `kipivo service stop` before reconnecting. After a crash, reopening the desktop app, checking status or listing tasks can restart the worker. The worker restores queued tasks and marks unfinished requests interrupted. It waits for an explicit retry before sending them again.

The foreground command `kipivo serve --recover` rechecks the crash marker under the queue lock. It exits without processing jobs if a deliberate stop already cleared that marker.

On a headless Linux machine, run `kipivo serve --profile prod` in the foreground under a user service manager if you need restart on login or after a crash without opening a client. Use an absolute launcher path and the same OS account that owns the model settings. Kipivo installs no login or system service. The worker uses a Unix socket or Windows named pipe and opens no TCP listener.

## Build from the repository

Run `pnpm dev models` and `pnpm dev chat --project .` to use the development profile. `pnpm build:cli` creates `apps/cli/dist/kipivo.mjs` for Node.js 24 or later. The built script and Linux archives default to production.

Run `pnpm bundle:cli x64 arm64` on a build machine with tar to produce both Linux archives under `target/cli/`. Pass one architecture to build only that archive. The first build downloads the pinned Node.js distributions. Subsequent builds verify cached archives before reuse.
