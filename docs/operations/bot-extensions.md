# Bot extensions

Open **My Bots → More tools → Bot extensions** in the main desktop window. Web search, page reads, MCP connections and Pi packages are disabled for each Bot until you save its permissions. Use a chat model with function calling. The floating window, jobs and chats with attachments or project search do not receive these tools.

## Search and read a website

1. Select `web_search` or `fetch_content` under **Pi Web Access**. Save the permissions and use **Test connection** to check tool discovery. The test loads the server but does not run a search.
2. Ask the Bot to search for a public topic or read a public HTTPS page. Check the actual query or URL in the conversation. Allow it once or decline within 45 seconds. Each new call requires a new decision.
3. The provider receives the approved arguments. The chat model receives bounded text from the tool. Source addresses on the activity card omit URL queries and fragments. Treat external content as untrusted. A failed read can be put back in the composer for review. A call with uncertain delivery is never replayed automatically.

Kipivo uses [Pi Web Access](https://github.com/nicobailon/pi-web-access) via the [Pi MCP client](https://github.com/earendil-works/pi/tree/main/packages/mcp). The built-in configuration requests up to five results and supports one direct HTTPS text fetch per call. It does not expose repository cloning, private login sessions or access to local files. Interactive approvals do not confer scheduled access.

For a scheduled summary, separately enable scheduled search on the Bot and review the automation in **Automations**. Put the exact public search terms in the task, for example “Search for ‘Pi release notes’ and summarize the latest changes.” The only Pi tool available on a scheduled chat is search, and its query must be a substring of the reviewed task. Changes to scheduled permissions or the provider revision invalidate the previous task fingerprint. Review and enable the task again. Literal reminders do not use a model or Pi.

## Add a site-specific tool

The [npm example](../../examples/pi-npm/index.mjs) contains a Pi tool, a package manifest and a Skill. It sends one package name to the public npm registry, restricts the destination and returns selected fields with the source URL.

Use Node 24 and run these commands at the repository root. Set `PROFILE_DIR` to the absolute directory of the local Core profile that owns this Bot, usually under `$KIPIVO_STATE_DIR/users/<account-hash>`. Use a temporary directory to try the installer independently.

```sh
pnpm --filter @kipivo/daemon... build
pnpm --filter @kipivo/daemon pi "$PROFILE_DIR" install npm extension "$PWD/examples/pi-npm"
pnpm --filter @kipivo/daemon pi "$PROFILE_DIR" list
```

Reload the extension center. Enable `npm_latest` and optionally `npm-release`, then ask for the latest public release of `@voidmix/ui`. The model can discover the tool and read the enabled Skill on demand. To add another service, copy the example, change the package and tool names, constrain the request to that service, return a small result, and install it under a new ID.

```sh
pnpm --filter @kipivo/daemon pi "$PROFILE_DIR" update npm extension "$PWD/examples/pi-npm"
pnpm --filter @kipivo/daemon pi "$PROFILE_DIR" remove npm
```

Installation accepts a local directory or a pinned npm spec such as `npm:package-name@1.2.3`. For JavaScript MCP servers, use `stdio` in place of `extension` and provide an optional package-relative entry file after the spec. The default entry comes from the package's bin field. Only read-only, non-command stdio tools are offered. For an existing [local HTTP MCP service](bot-mcp.md), approve its tools in the MCP section first, then independently enable chat access.

Only install packages you trust. Installation, connection tests and calls run package code with network access. The installer disables npm lifecycle scripts. Local directory imports skip node_modules, Git metadata and environment files. Use a dedicated package directory with no private files. Only the local operator can install code. Chat and RPC cannot supply a shell command or a package path. Use the installer for updates, since each replacement creates a new revision and requires new permissions.

The headless [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md) loads declared `pi.extensions` and `pi.skills` paths. It supports tool registration, session start and shutdown, tool call and result hooks, and enabled text Skills. Each call starts a fresh worker with a temporary home, filtered environment and Node file access restrictions. These controls do not sandbox hostile code. Interactive terminal controls, persistent extension sessions, native addons, child commands, ambient credentials and unrestricted filesystem access are outside this host. Tool arguments are flat JSON objects with scalar values.

## Inspect and approve from the CLI

```sh
kipivo bot mcp catalog --bot "$BOT"
kipivo bot mcp probe --bot "$BOT" --source web --revision "$REVISION"
kipivo bot mcp configure --bot "$BOT" --source web --revision "$REVISION" --allow web_search,fetch_content --scheduled off --confirm
kipivo bot mcp activity --bot "$BOT"
kipivo bot mcp activity --bot "$BOT" --request "$REQUEST_ID"
kipivo bot mcp approve --bot "$BOT" --id "$ID" --digest "$DIGEST" --confirm
```

Use the revision from the catalog. Configuration replaces that source's permissions. Use `--allow none` to clear tools and `--skills name1,name2` to select Skills. Inspect a pending request's parameters before approving it, or use `decline`. Parameters are only available during review. SQLite retains call metadata, status, digest and sanitized web sources. Stopping a reply, revoking a grant, changing versions or restarting Core prevents a stale pending call from being submitted.
