# Kipivo

Kipivo is a local-first desktop chat app. The Go process manages conversations, answer branches, Bots and scheduled runs in a separate local workspace for each account and service origin. Use a local fixture or configure an OpenAI-compatible endpoint. A verified login unlocks the workspace. Local history stays on this device and remains usable during a temporary outage in an already verified session. The product domain is `kipivo.com`. The [desktop app](./apps/desktop/mygo.json) is named `Kipivo` and uses the bundle identifier `com.kipivo.desktop`.

## Project direction

The [0.1.0 archive](./docs/archive/0.1.0.md) describes the original baseline. The [0.1.23 candidate](./docs/verification/0.1.23.md) adds [Google and GitHub sign-in](./docs/api.md#google-and-github-sign-in). The [0.1.19 candidate record](./docs/verification/0.1.19.md) covers the optional dedicated macOS keychain and sign-in recovery. The [0.1.18 candidate record](./docs/verification/0.1.18.md) covers account isolation, email verification and first launch. Configured models can use live search and page reads after you save their [capabilities](./docs/providers.md#model-settings) and authorize tool access. Native theme updates can queue offline and reconcile on the account screen.

- [Roadmap](./ROADMAP.md) tracks upcoming `0.1.x` patches. [Delivery plans](./docs/README.md#delivery-plans) link changes to checks and user journeys.
- [Architecture](./ARCHITECTURE.md) maps the current code and proposed ownership boundaries.
- [Engineering guides](./docs/README.md) cover desktop behavior, the API, message branches, context, providers, storage, security, diagnostics and verification.
- [E2E acceptance](./docs/e2e.md) defines release evidence for each surface. [Feature interactions](./docs/interactions.md) maps controls to visible outcomes, recovery and journey IDs.
- [Decision records](./docs/adr/README.md) explain the trade-offs and when to reconsider them.

## Local development

Use Bun 1.4.5 and Go 1.27.5. Run these commands from the repository root. If you already use custom Git hooks, see [Commit conventions](#commit-conventions) before enabling the project hooks.

```sh
bun install --frozen-lockfile
bun run hooks:install
bun run dev
```

The Go module pins the MyGo CLI. The first build downloads the Go dependencies, and `go tool mygo` runs the CLI without a global installation.

The [native launcher](./apps/desktop/scripts/dev.ts) starts Vite at `http://127.0.0.1:5173` and checks its listener before starting MyGo. For a browser preview, run `bun run dev:web` separately. The browser shows a preview label and omits native chat. All desktop development modes use the fixed port from [MyGo](./apps/desktop/mygo.json). The [port guard](./tools/vite-port.ts) rejects conflicting values. Stop one mode before starting the other.

### Isolated native development

Run **`bun run dev`** on macOS or Linux. It reads [`kipivo.dev.yaml`](./kipivo.dev.yaml) at startup. Restart the command after changing the setting. The file accepts only the storage type. Keep account details and API keys out of it.

| `credentialStore`  | Native development behavior                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sqlite` (default) | Keep sessions and provider keys across Go rebuilds in an isolated [SQLite credential database](./docs/storage.md#development-storage). Use ad hoc signing on macOS. No Keychain or Secret Service unlock is needed. |
| `system`           | Test macOS Keychain or Linux Secret Service with separate development service names, workspace and WebView data. This uses MyGo’s default development signing behavior.                                             |

**Use test credentials only.** SQLite mode stores its decryption key alongside the database. Both modes disable login items. The packaged app ignores this configuration.

For login, run [the local API](#database-and-authentication) against a development database in a separate terminal with `bun run dev:api`. The default origin is `http://127.0.0.1:3001`. Development accepts only loopback overrides for `KIPIVO_ACCOUNT_URL`. Sign in with a test account. Session verification still runs on startup.

## Pi, skills, plugins and background tasks

Kipivo runs the upstream Pi agent loop in a Bun worker. The same worker selects context, plans summaries and handles intent, plan and memory suggestions. Go checks permissions, counts tokens, calls the provider and owns local storage and native actions. MyGo packages a separate Pi executable for the desktop. The standalone CLI embeds it. See [packaging and startup measurements](internal/piworker/README.md). Install the pinned dependencies first. For a standalone smoke test, run

```sh
bun install --frozen-lockfile
bun run build:cli
printf '%s\n' 'Hello' | ./dist/kipivo pi -fixture
```

After editing the worker, run `bun run build:pi` before invoking Go tests directly. The workspace desktop tests and live suites build the worker automatically. See the [worker protocol](docs/adr/0008-pi-and-daemon.md) for the runtime boundaries.

Standard is the default for development, builds and releases. To try the experimental native [Slim worker](internal/piworker/README.md#experimental-slim-build), run `bun run build:slim` for the desktop or `bun run build:cli:slim` for the CLI. Run `bun run test:slim` for offline Go tests and vet. Slim uses a pinned preview of Bun with AOT and Trim. It writes separate artifacts and keeps the same desktop identity.

The fixture is deterministic and never contacts a model. To check a live OpenAI-compatible model, set `MODEL_API_URL` (API base URL), `MODEL_TYPE` (model ID) and `MODEL_API_KEY` (raw key) in the root `.env` (see [.env.example](./.env.example)) or your shell. Run `bun run test:model` from the repository root. A bare origin defaults to `/v1`. A custom base path or a full `/chat/completions` URL also works.

The command first checks local conversation suggestions, then makes multiple billable requests through Pi. Use a model that supports streamed tool calls. The suite checks the following behavior in temporary workspaces with public web tools disabled.

- A streamed text reply and an explicitly selected Skill return the expected codes.
- The model requests a Skill file on demand, calls a local Pi plugin with the right argument and delegates a task to a partner Bot. Each case requires one matching approval, successful execution and the result in the final reply. The Bot case also verifies the linked child conversation.
- The desktop classifier processes synthetic Chinese and English drafts individually. The tests compare local hints and model suggestions against the same examples for sending, quoting and asking for clarification.

Run `bun run test:model:multi` to run just the multi-turn cases included in `bun run test:model`. A successful multi-turn pass makes 31 model requests including three intent classifications and one plan suggestion. It verifies a reviewed goal after reopening SQLite, checks that confirmed preferences follow the Bot into another conversation, and compares the recorded context with the actual calls. It checks follow-ups after editing a branch and reopening SQLite, passing a Skill result to a plugin on the next turn, delegating from earlier context, and quoting or continuing an existing conversation. The tests also inspect which messages reach the provider to catch accidental sharing across branches or conversations.

Open **目标与计划** to set a goal, mark the current step and review previous versions on the selected branch. Loading an older version creates a draft. Save it to append a revision. **用模型整理** proposes an editable plan and memory suggestions using the current model. Confirm a new note or select the existing preference it replaces. You can also correct a saved note in Bot settings.

In ordinary chat, a model with tool calling can suggest one lasting preference from your message. Review the quote below the answer. **记入长期记忆** saves it for that Bot across conversations. **忽略** dismisses it. Neither action sends a new message or clears your next draft. The [inline suggestion](docs/context.md#goals-plans-and-long-term-memory) expires after 15 minutes or a change of branch.

**调用记录** loads 25 request headers per page. Expand one to see its [context snapshot](docs/context.md#model-calls-and-context-snapshots), output parts and saved plan. **模型能力** lets you choose an offline vocabulary for a custom model alias. Automatic detection falls back to an estimate for unknown models. Compare the estimated input with the provider's reported usage when available.

When the original history exceeds the model window, Kipivo can [summarize earlier turns](docs/context.md#automatic-compaction) automatically. This may make one extra billable call to the current model. The **上下文** preview shows planned compression and cached coverage without sending a request. The original messages stay in the local profile.

Use `bun run test:model:long` separately for long-context stress testing. A full pass makes 55 regular model requests plus summary calls (typically three). A 50-turn synthetic conversation changes the client window between 32,768, 2,624, 21,000 and 4,096 tokens. It checks recall from summaries alone, corrections, reuse, explicit gaps and restoration of the raw branch. Additional cases exercise [whole turns and tool results](docs/context.md#selection-order). The log reports counts without message contents. This suite is excluded from `bun run test:model`.

Open **并行任务** in an existing conversation to [compare models, run plan steps or set a shared budget](docs/parallel.md). The default chat flow stays single-model. Bot handoffs and authorized read-only tools can overlap.

`bun run test:model:parallel` runs a separate billable stress suite. It uses the configured model for serial and 2/4/8-way streams, two simultaneous 50-turn conversations with compaction, two Bots, a three-step plan and four model selection modes. The selection tests register the same configured model under two local provider IDs. Expect at least 131 model requests plus summaries. The tests store synthetic data in temporary profiles and print aggregate usage and timing.

Run `bun run test:model:tasks` for the [durable plan check](docs/verification/task-execution.md#live-plan-check). A full pass sends **seven billable requests** and requires streamed input and output token counts. The test exits the host after the provider returns the merge result, reopens the temporary workspace and explicitly confirms a second call for that step. It then edits one input and replays only that step and its dependent merge. It checks provider usage against the call ledger, events and task budget.

For [scheduled delivery](docs/adr/0025-scheduling-in-chat.md), type `2分钟后发我下当前的时间` and press **Send** or Enter. With tool calling enabled, Pi can propose a schedule in the normal chat turn. This adds the tool description and schema to the request. It takes no separate classification call. The model can use earlier turns to understand follow-ups. Only confirmation creates a task.

With a text-only chat model, Kipivo checks the submitted draft in one potentially billable request before chat. This request contains the draft text, reference time, weekday and zone. A creation decision includes the preview. Under **模型 → 意图识别模型** you can choose a different model for this check and conversation-reference suggestions. Chat and scheduled execution keep their own model. Local recognition covers unavailable classification. **定时** opens the manual editor without calling a model.

Review the time, zone and action before confirming. Keep the tray process or daemon running. Clock readings and literal reminders work offline at delivery. Scheduled model jobs use the model’s context and output settings by default. To cap the total input and output across all rounds of one execution, fill in **每次 Token 预算** during review. Clear the field to remove that cap. Existing schedules keep their reviewed budgets. A live lookup such as a currency conversion requires a model with tool calling and a separate scheduled search grant. If prompted, open **设置联网** to verify or switch the model and review the scheduled search permission. Preview again before confirming.

Run `bun run test:model:schedules` for the [live schedule suite](apps/cli/pi_schedules_test.go). A successful pass expects **seven billable requests** across an isolated lookup decision, a text-only preview, a native chat proposal, two isolated model jobs and a report with a search follow-up. It uses synthetic drafts, a controlled search result, temporary profiles and injected deadlines. It checks that a local clock and a second report after grant revocation make zero calls.

The live tests use only test data and in-memory credentials. Ordinary `go test ./...` and `bun run check` runs exclude them.

For a custom prompt, set `KIPIVO_PI_API_KEY` in the environment for your chosen OpenAI-compatible endpoint. Pipe the prompt into `./dist/kipivo pi -model MODEL -endpoint https://example.com/v1 -skill ./SKILL.md`. Omit `-skill` for ordinary prompts. Each standalone invocation uses a temporary database and offers web search and public page reads to the model by default. Use `-web=false` for text-only models or to disable web tools. The CLI has no access to installed desktop integrations or saved desktop credentials.

Type `/` in the composer for the built-in `/search`, `/research`, `/read`, `/summarize`, `/meeting-notes`, `/review`, `/translate` and `/rewrite` commands. Arrow keys select a command, Tab inserts it and Escape closes the suggestions. For example, try `/translate English 你好`. See [Pi skills and prompt templates](docs/pi-resources.md) for local discovery, approval boundaries and CLI options.

To [work across Bots and conversations](docs/bot-collaboration.md), start a message with `@BotName` to contact another Bot, `@conv_…` to continue an existing conversation, or `#conv_…` to quote one. Paste a conversation ID to preview it and choose **发送到此会话** or **引用此会话**. When local rules cannot interpret a new task, the composer may send the task text to your selected model for a suggestion. Only you can choose and confirm the action. You can also use the composer's **发给** and **引用** menus to insert an address. For model-initiated delegation, enable partners under **Bot → 协作伙伴** and choose **协作** with a tool-capable model.

Ask a question in chat or use `/research IANA example domains`. The globe in the composer opens **设置 → 联网搜索**. In this [one panel](docs/pi-resources.md#web-access) you can verify or switch models, test and change search sources, allow the next message to use web tools, and manage each Bot’s chat and scheduled permissions. The model check uses up to two billable test requests. Verifying the model leaves all Bot grants unchanged.

In the desktop settings, open **技能** and try the weekly report example or import a trusted `SKILL.md`, folder or `.skill.json`. Review and install the package, then enable it for a Bot. Type `/` in chat, use `/skill:weekly-review`, or select the skill in **定时任务**. Optional matching uses the skill name, description and YAML `triggers` entries. Models with tool calling can also request a file from an opted-in skill. Ambiguous matches require explicit selection. Scheduled runs always require explicit skill selection. Use **导出分享包** to share the text package without Bot grants.

The supported [Pi skill format](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md) includes a YAML header with a name, description and optional `disable-model-invocation`, followed by Markdown. Packages may contain text files under `references/`, `templates/` and `assets/`. The limits are 25 files, 64 KiB per file and 256 KiB total. Skill packages contain text only.

In **插件**, choose **试用文本统计示例** or import a single JavaScript or TypeScript file that uses `pi.registerTool()`. Select **检查插件**, review the source and tool descriptions, then confirm installation. Enable the plugin for the selected Bot. Ask a model that supports tools to count characters and approve the call. See [writing and testing plugins](docs/plugins.md) for the supported Pi API, offline CLI and isolation limits.

**MCP 服务** discovers local Streamable HTTP tools. Check the list and enable a trusted service per Bot. Tool calls require approval.

For an optional background session, quit the desktop, start the packaged executable with `--daemon` in a separate terminal, then reopen the GUI. On macOS the executable is `Kipivo.app/Contents/MacOS/Kipivo`. On Linux use the packaged `kipivo` desktop executable. Keep the daemon process running. Use the CLI to inspect or control it.

```sh
./dist/kipivo daemon status
./dist/kipivo daemon bots
./dist/kipivo daemon skills -bot BOT_ID
./dist/kipivo daemon plugins -bot BOT_ID
./dist/kipivo daemon tasks
./dist/kipivo daemon run-now -schedule SCHEDULE_ID
printf '%s\n' '/skill:weekly-review Summarize this week' | ./dist/kipivo daemon run -bot BOT_ID -provider PROVIDER_ID -model MODEL_ID
./dist/kipivo daemon receipt -request-id REQUEST_ID
./dist/kipivo daemon stop
```

A fresh `daemon run` writes a UUID to stderr before submission. Save it to recover a lost reply with `daemon receipt -request-id REQUEST_ID` in the same account. To check the exact intent, repeat the original command and stdin with `-request-id REQUEST_ID`, including the same optional `-token-limit`. Both recovery paths are read-only. A missing receipt means the outcome is unknown. Omitting the ID starts a new intent and can incur another charge. See [command admission](./docs/adr/0021-command-admission.md).

The daemon grants processes under the same OS user access to the active workspace. Sign out to lock the profile. Quit the GUI and stop the daemon before an upgrade. See [execution, permissions and lifecycle](./docs/adr/0008-pi-and-daemon.md).

## Linux

The desktop needs GTK 4.14 or later and WebKitGTK 6.0. To build both Linux targets from the repository root, run

```sh
bun run build:web
bun run build:pi linux-x64
bun run build:pi linux-arm64
(cd apps/desktop && go tool mygo build -skip-build-command -platform linux/amd64,linux/arm64)
```

The packages are in `apps/desktop/build/linux-amd64/` and `apps/desktop/build/linux-arm64/`. In packaged builds and the `system` development mode, sign-in and provider keys require the user session bus and an unlocked default [Secret Service](https://specifications.freedesktop.org/secret-service/latest/) collection, such as GNOME Keyring. If the session bus or keyring service starts late, silent login retries automatically. For a locked collection, unlock it in the desktop session and retry. Login startup uses MyGo’s XDG autostart entry. In default tray mode, closing the window leaves the scheduler running until you quit the application or log out. On desktops without a tray host, launch Kipivo again to reopen the window.

For a headless inspection, run `go run ./apps/cli status`. Add `--profile <owner-digest>` for a read-only conversation count. This works alongside the desktop writer without a display, D-Bus or saved credentials. See [storage and credential recovery](./docs/storage.md#location-and-ownership).

## Workspaces

| Path             | Responsibility                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/desktop`   | MyGo window, Go services, and a React and TypeScript frontend. TanStack Start uses file-based routes in `src/routes`.                                              |
| `apps/api`       | Hono routes Better Auth and oRPC requests. Vite uses the Nitro plugin to build the standalone Bun server.                                                          |
| `packages/db`    | PostgreSQL connections, migrations, and in-memory PGlite tests through `@voidmix/drizzle`. See the [schema](./packages/db/src/schema.ts).                          |
| `packages/auth`  | Better Auth and its Drizzle adapter. Server code imports `@kipivo/auth/server`. Browser code imports `createKipivoAuthClient(baseURL)` from `@kipivo/auth/client`. |
| `packages/email` | Server-only [Resend and SMTP delivery](./packages/email/src/index.ts) and [configuration](./packages/email/src/env.ts) validated by `@voidmix/env`.                |
| `packages/ui`    | Shared React components and the Tailwind CSS theme, available through `@kipivo/ui` and `@kipivo/ui/theme.css`.                                                     |

Bun manages workspaces and dependencies. Turborepo coordinates development, checks, and builds. The desktop app, CLI and internal services share the root `go.mod` and `go.sum`.

## Common commands

| Command              | Purpose                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| `bun run generate`   | Regenerate the TypeScript client from Go bindings.                                                        |
| `bun run lint`       | Check source names and run Oxlint.                                                                        |
| `bun run lint:names` | Check [file naming conventions](./AGENTS.md#file-naming) for tracked and new source files.                |
| `bun run format`     | Format files with Oxfmt.                                                                                  |
| `bun run typecheck`  | Check TypeScript types across workspaces.                                                                 |
| `bun run test`       | Run workspace Vitest suites, Go tests and `go vet` through Turbo.                                         |
| `bun run test:e2e`   | Run Go tests and Chromium interactions. Install Chromium once with `bun run playwright install chromium`. |
| `bun run test:email` | Test mail settings, verification and recovery messages, and transport errors without sending email.       |
| `bun run test:tools` | Run Vitest for tooling and skill metadata.                                                                |
| `bun run test:watch` | Watch Vitest projects. Use `--project email` to focus on email.                                           |
| `bun run check`      | Check the workspace, run tests, and build the frontend and API without packaging MyGo.                    |
| `bun run build:web`  | Build the TanStack Start frontend and prerender the home page.                                            |
| `bun run dev:api`    | Start the Vite development server with the Nitro plugin.                                                  |
| `bun run test:api`   | Run the authentication and oRPC tests with PGlite or an explicit test database.                           |
| `bun run build:api`  | Check, test, and build the Bun API with Vite and Nitro.                                                   |
| `bun run start:api`  | Run the built API with Bun.                                                                               |
| `bun run build`      | Check types, run tests, build the API, and package the desktop app.                                       |

MyGo generates `apps/desktop/src/mygo.gen.ts`. TanStack Start generates `apps/desktop/src/routeTree.gen.ts` during development or a build. Commit both files so a fresh checkout can run type checks immediately. Regenerate them when you change bindings or routes.

## Agent-assisted development

Use `$kipivo-desktop` for desktop and shared UI work, and `$kipivo-api` for the server, authentication, and database. The repository includes both skills. See [Choosing a skill](./AGENTS.md#choosing-a-skill).

```sh
bun run agent:check --plan   # Preview the scope and commands
bun run agent:check          # Select checks from pending Git changes
bun run agent:check desktop  # Check the desktop and UI, run Go tests, and build the frontend
bun run agent:check api      # Check migrations and types, run in-memory tests, and build the API
```

Automatic selection considers staged, unstaged, and untracked files. Changes confined to root Markdown files, Markdown under `docs/`, or project skills run lint, formatting, and agent checks. Changes across both application areas, unknown paths, or a clean worktree trigger the full check. Choose a scope explicitly to focus on one area during development.

Run `bun run check` before handing off work. To check just the tooling types, scope selection, and skill metadata, use `bun run check:agent`.

## Database and authentication

The packaged login screen, theme controls and `bun run check` work without a running PostgreSQL server. Entering the workspace requires a valid session. Start the account service before signing in or restoring a session. Signed-out visits to `/` go to `/login`.

MyGo uses the Go account bridge. Its default API origin is `http://127.0.0.1:3001`. To embed a default service for Finder launches, run `KIPIVO_BUILD_ACCOUNT_URL=https://api.example.com bun run package:mac` with your own canonical HTTPS origin. Set `KIPIVO_ACCOUNT_URL` in the desktop process environment to override the packaged value with another trusted HTTPS or loopback HTTP origin. The build setting is public metadata and must contain no credentials. The browser uses its same-origin proxy. When the API origin is the loopback default, Better Auth accepts the fixed local Vite preview at `http://127.0.0.1:5173`. Other deployments retain their configured origin.

After upgrading, sign in to a new [account workspace](./docs/adr/0007-account-workspaces.md). Previous shared history, files and provider credentials stay untouched. Choose **配置模型服务** to connect a model, or **先体验离线演示** for the local fixture. See [optional Resend and SMTP settings](./docs/api.md#email-verification-and-recovery) for verification and password recovery.

To develop the API, create an empty PostgreSQL database named `kipivo_next`. Copy [.env.example](./.env.example) to `.env` in the repository root and set `DATABASE_URL` for your local database account. Generate a unique `BETTER_AUTH_SECRET` with `openssl rand -hex 32`. Store it in `.env` or a server-side secret manager.

```sh
bun run db:migrate
bun run dev:api
```

The API validates its server settings with `@voidmix/env` at startup. Vite loads the root `.env` during development, and Bun loads it for `start:api` and `db:migrate`. Shell variables take precedence. Migrations require only `DATABASE_URL`. Builds and in-memory tests need no credentials.

API development and the built Bun server both use [port 3001](./apps/api/src/port.ts). They listen on `127.0.0.1` by default. Stop one before starting the other. Omit `PORT` and `NITRO_PORT` or set them to `3001`. Conflicting values and `NITRO_UNIX_SOCKET` prevent startup. A request to `http://127.0.0.1:3001/api/auth/get-session` returns `null` when signed out. Keep `BETTER_AUTH_URL` aligned with the caller's origin, including when a reverse proxy serves a different public port.

Hono serves `GET /api/health` and routes `/api/auth/*` to Better Auth. Use the [ApiClient type](./apps/api/src/rpc.ts) with an oRPC v2 fetch link. Set `url` to `/api/rpc` and pass the server origin separately in `origin`. Keep `@orpc/client` and `@orpc/server` on the same beta version. The `me()` procedure returns the signed-in user's ID, name, and email. It returns HTTP 401 for missing or revoked sessions.

Run `bun run build:api` and then `bun run start:api` to test the production server locally. Deploy the entire `apps/api/.output` directory and run `bun .output/server/index.mjs` with the database and authentication environment variables set at runtime.

For a public deployment, forward `/api/auth/*` and `/api/rpc/*` through a same-origin HTTPS reverse proxy. Set `BETTER_AUTH_URL` to the public origin without a path. Email delivery, email verification, and third-party sign-in are not configured.

After changing the schema, run `bun run db:generate --name <name>`. Review and commit the generated SQL and snapshot together. Run `bun run db:check` to validate the migration history. Only `bun run db:migrate` applies migrations to the target database.

## Continuous integration

[GitHub Actions](./.github/workflows/ci.yml) runs on pushes and pull requests targeting `next` or `main`, and on manual dispatch.

The Ubuntu jobs run in parallel. CI reads the Bun version from `package.json` and the Go version from `go.mod`.

- **Workspace checks** run Oxlint, Oxfmt, TypeScript, email tests, API tests with PGlite, Chromium interactions and the frontend build. They verify the prerendered home page and generated routes. Pull requests also run Commitlint.
- **Linux** runs the Go desktop, CLI and provider tests. After a native Linux build, `bash tools/linux-smoke.sh` runs the Standard app in Xvfb with a private session bus and GNOME Keyring. It checks silent login, a visible window on relaunch, session revocation and locked credentials. Manual runs with `test_slim` enabled repeat these checks in a fresh session with `bash tools/linux-smoke.sh --slim` after `bun run build:slim`. See the [Linux job](./.github/workflows/ci.yml) for test dependencies.
- **PostgreSQL** checks for missing migrations, applies migrations twice to a disposable PostgreSQL 17 database, and runs the authentication and oRPC tests. It starts the built Nitro server with Bun and checks the health endpoint and HTTP 401 for anonymous `me()` calls.
- **macOS** starts after the workspace checks pass. It runs Go tests with race detection and `go vet`, regenerates MyGo bindings, builds the desktop app, and checks generated files and the app signature. GitHub retains the DMG for seven days.

Use `bun run test` for the full suite or `bun run test:api` for the API alone. Vitest applies the same SQL migrations in memory by default. To test against PostgreSQL, first apply the migrations to an empty, dedicated `kipivo_test` database. Use a test-only role and verify the destination independently. Pass a URL without query parameters as `TEST_DATABASE_URL` to `bun run test:api`. The test helper rejects query parameters and fragments and verifies the connected database name. Turbo passes the selector to `api#test`. See [test database selection](./docs/verification.md#database-selection). Use a disposable database because the tests create accounts with randomly generated credentials.

## Commit conventions

Run `bun run hooks:install` once per worktree after installing dependencies. This validates [lefthook.yml](./lefthook.yml) and points the current worktree's `core.hooksPath` at the tracked `.githooks` scripts. If you use custom hooks, keep your hook path and call the corresponding project scripts from your hooks instead.

- `pre-commit` runs Oxlint and Oxfmt in parallel on files selected from the staging area. It skips skills, generated bindings, routes, and migration snapshots. Checks read the working copy and leave the index untouched.
- `commit-msg` checks the message with Commitlint.

Bun dependency install scripts are disabled through `trustedDependencies` so Lefthook cannot install hooks into the shared Git directory during dependency installation. Use `bun run lefthook validate` to check the configuration.

Use `type(scope): subject` for commit headers. The scope is optional. See the [Commitlint configuration](./commitlint.config.mjs).

- Use one of the lowercase types `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert`.
- Use kebab-case for scopes, such as `desktop`, `ui`, or `build-tools`.
- Put one space after the colon. Write the subject in English or Chinese and preserve the capitalization of names such as MyGo. Limit the header to 100 characters and omit the trailing period.
- Leave a blank line before the body and before the footer. Mark breaking changes with `!` before the colon or a `BREAKING CHANGE:` footer.

```text
feat(desktop): add a system theme option
fix(ui): prevent a flash when restoring dark mode
docs: expand the MyGo development guide
```

Check a message before committing with the following command.

```sh
echo 'feat(desktop): add a system theme option' | bun run commitlint
```

## Desktop releases

MyGo embeds only `apps/desktop/dist/client`. The production window loads prerendered HTML and static assets from `mygo://localhost/`. It starts without Bun, Node.js or a local HTTP server. During an OAuth attempt Go briefly listens on a private loopback port. Expose native capabilities through Go bindings and avoid dependencies on TanStack Start endpoints that require a persistent server.

Builds go to `apps/desktop/build/<platform>-<architecture>/`. On Apple Silicon, the build produces `Kipivo.app` and a DMG. Run `bun run version:check` to validate the two desktop manifests and the app identity. Set `KIPIVO_PREVIOUS_VERSION` to enforce a strictly newer patch. For example, a transition from `0.1.9` to `0.1.10` passes.

Run `bun run package:mac` on macOS to build, verify the app and disk image, then write a `.dmg.sha256` sidecar. The default is ad hoc signing. Set `KIPIVO_SIGNING_IDENTITY` to select an available signing identity. Packaging skips notarization and leaves installations untouched. From the artifact directory, run `shasum -a 256 -c kipivo-0.1.23-arm64.dmg.sha256` for the current Apple Silicon candidate.
