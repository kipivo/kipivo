# Pi skills and prompt templates

Kipivo uses the Pi agent loop. The [Bun policy](../tools/pi-resources.ts) selects [skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md) and [prompt templates](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/prompt-templates.md) from profile metadata supplied by [Go](../internal/skills/resolve.go). Desktop, daemon, CLI and preview use the same command rules. Bun handles trigger matching, ambiguous matches, quoted arguments, positional substitutions and reference selection. Go checks explicit commands, scheduled access, package integrity and the active Bot binding. Only Go can resolve a selected file from the authorized package.

Skill selection runs outside the SQLite transaction. Before accepting the message, the host rechecks the selection revision and catalog, including the activation of each binding. A failed match leaves the conversation unchanged. After a manual command, automatic match or approved file read, subsequent tool dispatches and model calls require the same activation. Turning a skill off and back on creates a new activation even at the same version. Activation identifiers stay out of model call records.

## Try a command

Type `/` in chat. Use the arrow keys and Enter to insert a suggestion, Tab to complete the first match or Escape to dismiss. Use **上下文** to check the expanded text before sending a template.

| Command          | Example                             | Result                                         |
| ---------------- | ----------------------------------- | ---------------------------------------------- |
| `/search`        | `/search IANA example domains`      | Public sources for a topic                     |
| `/research`      | `/research IANA example domains`    | Cross-check sources and cite evidence          |
| `/read`          | `/read https://example.com/`        | Read and summarize a public page               |
| `/summarize`     | `/summarize [report]`               | Main findings, evidence and open questions     |
| `/meeting-notes` | `/meeting-notes [transcript]`       | Decisions, owners and deadlines                |
| `/review`        | `/review [diff]`                    | Findings based on the supplied code            |
| `/translate`     | `/translate "British English" 你好` | Translation into the first argument's language |
| `/rewrite`       | `/rewrite [draft]`                  | A concise revision                             |

These eight Kipivo examples ship with each profile. The first six are skills, the last two are templates. They start enabled for explicit invocation. Previously installed commands with matching names keep their existing contents and grants. Removing a command affects all Bots in the profile. Disabling it affects the selected Bot.

## Web access

Interactive Bots start with two independent web permissions. **设置 → Bot 管理** can turn off automatic search or reading. This makes the corresponding action ask for approval. The composer shows the active policy. Scheduled tasks and detached daemon runs need their own grants. Upgrading leaves existing interactive grant history intact, including revoked or temporary grants. Only capabilities with no interactive grant history receive a default grant.

Use **模型服务 → 测试连接并获取模型**. A provider that explicitly advertises tool support enables it for that model. Manual settings take precedence. If metadata is missing, confirm the model supports tool calls before checking **模型能力 → 支持工具调用** and saving. The offline fixture stays local. Pi can propose searches for current facts and page reads for public links without a slash command. The model decides when to call a tool. A command does not override a permission.

Under **设置 → 联网搜索**, choose one primary and one fallback for the current profile. Search terms go to the selected service. The fallback receives the same query once if a search fails or yields no usable results. Cancellation and blocked destinations stop the request. Select **不使用备用源** to restrict queries to a single service. A public page read contacts the page directly. Search results and page text return to the model.

| Source                                                                                   | Setup                                                                                        |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| DuckDuckGo                                                                               | Default HTML search without a key. Automatic fallback uses DuckDuckGo Lite.                  |
| [Brave Search](https://api-dashboard.search.brave.com/documentation/services/web-search) | Supply a Brave Search API key.                                                               |
| [Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search)            | Supply a Tavily API key for basic search.                                                    |
| [SearXNG](https://docs.searxng.org/dev/search_api.html)                                  | Enter a public HTTPS instance with JSON output enabled. The app appends `/search` if needed. |

Automatic fallback from the other three sources uses DuckDuckGo. An optional `KIPIVO_SEARCH_ENDPOINT` replaces the DuckDuckGo HTML endpoint for the process that owns the workspace. Automatic Lite fallback is disabled for that override. Search API keys use the account's credential store, isolated from model keys. To remove a key, deselect the provider in both menus, select the deletion checkbox and save. External services may charge for requests.

The standalone CLI uses DuckDuckGo by default. Use `-web=false` for a model without tools or to disable search and page reads. It does not load desktop search credentials.

## Discover and review

Under **设置 → 技能**, select **发现本机 Pi 资源**. This reads metadata from the current OS user's `~/.pi/agent/skills`, `~/.agents/skills` and `~/.pi/agent/prompts` directories on demand. The list includes up to 128 supported entries. Skill discovery looks for nested `SKILL.md` files and top-level Markdown files with skill frontmatter. Prompt templates are direct Markdown children of the prompts directory. Hidden paths and symbolic links are skipped. The desktop never walks its working directory for project instructions.

Review the exact files before confirming. Local discovery supports text files under `references/`, `templates/` and `assets/`. Scripts are skipped. The desktop stores a snapshot in the current account's SQLite database. Local edits take effect after another review and installation. Imports start disabled, and replacing a command clears existing Bot bindings. Use **导入模板** to import a Markdown template directly.

## Skills and model access

Use `/skill:name [request]` to choose a skill explicitly. The short form `/name` also works. The user request excludes the command prefix. The model receives the selected instructions and references named by the skill body. Mentioning a file in the user request alone cannot add that file.

**自动匹配** allows keyword matching and model discovery for interactive chats. Keyword matches load the selected skill before the model turn. Multiple matches require explicit selection. With a tool-capable model, the tool catalog also describes each opted-in skill. A model can ask to read `SKILL.md`, then request a specific supporting file. Review the file name in the approval prompt. A run grant covers the same skill's files for this run. Approval sends the file to the model. Tool events retain the file identity and outcome without copying the file body. Re-enabling or replacing the skill invalidates earlier file readers. `disable-model-invocation: true` prevents both automatic selection and model discovery.

Scheduled tasks require explicit commands. They never receive automatic file readers. Skill instructions cannot authorize shell commands, arbitrary file access or network operations. See [tool plugins](plugins.md) for isolated computation.

## Write a prompt template

Save the following as `explain.md` and import it. Command names use lowercase letters, digits and single hyphens, up to 64 characters. Names are shared by skills and templates.

```markdown
---
description: Explain a subject for a specific audience
argument-hint: "[audience] [topic]"
---

Explain this to ${1:-a beginner} using a concrete example.

${@:2}
```

Try `/explain "new team members" SQLite transactions`. Quoted phrases count as one argument. Use `$1`, `$2` and subsequent positions, `$@` or `$ARGUMENTS` for all arguments, `${1:-default}` or `${@:-default}` for defaults, and `${@:N}` or `${@:N:L}` for one-based slices. Expansion runs once without a shell. Expanded text is limited to 128 KiB.

## Standalone CLI

```sh
bun run build:cli
./dist/kipivo pi --list-skills --list-prompts
./dist/kipivo pi --project "$PWD" --list-skills --list-prompts
printf '%s\n' 'example' | ./dist/kipivo pi --fixture --skill ./my-skill
printf '%s\n' 'students gravity' | ./dist/kipivo pi --fixture --prompt-template ./explain.md
```

The explicit project directory adds `.pi/skills`, `.agents/skills` and `.pi/prompts` for listing only. Standalone execution uses a disposable database. Supply a trusted file or directory explicitly. The fixture exercises the local execution path with a deterministic reply. For a real answer use a configured model as described in the [CLI guide](../README.md#pi-skills-plugins-and-background-tasks).
