# Kipivo CLI

Use the built-in agent in a terminal without a desktop session, a Kipivo account or a background service. The model endpoint still needs to be reachable from this machine.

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

## Build from the repository

Run `pnpm dev models` and `pnpm dev chat --project .` to use the development profile. `pnpm build:cli` creates `apps/cli/dist/kipivo.mjs` for Node.js 24 or later. The built script and Linux archives default to production.

Run `pnpm bundle:cli x64 arm64` on a build machine with tar to produce both Linux archives under `target/cli/`. Pass one architecture to build only that archive. The first build downloads the pinned Node.js distributions. Subsequent builds verify cached archives before reuse.
