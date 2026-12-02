# Kipivo API

Run `docker compose up -d --wait` and `bun run db:migrate` from the repository root, then start the local control plane with `KIPIVO_DEV_LOGIN=1 bun run dev` (defaults to `http://127.0.0.1:3000`).

| Environment Variable                        | Purpose                                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                              | PostgreSQL connection string; defaults to `postgres://kipivo:kipivo@127.0.0.1:5432/kipivo`.                    |
| `REDIS_URL`                                 | Redis connection string; defaults to `redis://127.0.0.1:6379`.                                                 |
| `HOST` / `PORT`                             | Bind address and port; defaults to `127.0.0.1` / `3000`.                                                       |
| `BETTER_AUTH_URL` / `BETTER_AUTH_SECRET`    | Public Auth base URL and session secret. Production requires HTTPS and a dedicated generated secret.           |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth app credentials. Callback URL: `${BETTER_AUTH_URL}/api/auth/callback/github`.                     |
| `KIPIVO_DEV_LOGIN`                          | Set to `1` in non-production environments to enable `POST /api/auth/dev-login` with body `{"username":"dev"}`. |
| `RUNNER_LOST_GRACE_MS`                      | Grace period before marking a disconnected runner lost; defaults to 10 minutes.                                |

- `/rpc` uses the [shared oRPC contract](../../packages/protocol/src/rpc.ts). Users authenticate with Better Auth session cookies or signed Bearer tokens; `binding.link` uses `runner_token`.
- `GET /sse?topic=workspace:<id>&topic=run:<id>` accepts multiple `topic` query parameters. `invalidate` events carry only the topic in `data`. `listEvents({runId, afterSeq})` returns up to 500 items per page along a continuous persisted cursor.
- `/ws/runner` uses `Authorization: Bearer <runner_token>`. The first frame is `hello`, followed by application-level `ping` frames every 15 seconds to refresh the online TTL. See [WS fixtures](../../packages/protocol/fixtures/ws-messages.json) for wire examples.
- Device login posts `client_id: "kipivo-cli"` and `runner_name` to `POST /api/auth/device/code`. Open the returned `verification_uri` in a browser, sign in, enter the terminal's `user_code`, and confirm. The client polls `POST /api/auth/device/runner-token` at the returned `interval` with the same `client_id`, `device_code`, and `grant_type: "urn:ietf:params:oauth:grant-type:device_code"`. A successful response returns `runner_id` and a one-time `runner_token`.

`bun run check` or `bun --filter @kipivo/api test` creates and cleans up an isolated temporary test database. Set `TEST_DATABASE_URL` and `TEST_REDIS_URL` to target custom test services; the PostgreSQL user needs `CREATEDB` privileges.

## Bot Runtime

Bots default to executing on local Runners. You can pin a preferred Runner in Bot settings; when that Runner is offline, dispatched runs queue until it reconnects.

For a server-wide chat model, export `KIPIVO_BOT_API_KEY` and `KIPIVO_BOT_MODEL` before starting `bun run dev`. The default endpoint is `https://api.openai.com/v1`. To use another compatible endpoint, set `KIPIVO_BOT_BASE_URL` to its API base URL. A workspace owner can override the server model by adding a model credential in Settings and selecting that credential and a default model in account or workspace preferences.

Create a Bot with the **Cloud Bot** runtime, leave its default project empty, and send a message. A chat reply needs only the API and a configured model. To exercise repository work, bind a project to an online Runner, select the project as the Bot's default, and ask the Bot to make a change. With the ask policy, approve the dispatch in the conversation, then review the resulting Run's checks and diff before approving the merge. The Bot's executor setting applies to that downstream Run.

Cloud Bots can read authorized Memory, Skills, and text artifacts from their own runs. Workspace approval rules govern background dispatch.

## Mobile Push Notifications

After migrations, Mobile registers and unregisters devices via authenticated oRPC `pushTokens.register` and `pushTokens.unregister`. When a run reaches `awaiting_review` or `failed`, the API sends an Expo notification containing `task_id` and `run_id` to workspace owners. Delivery failures are logged under `expo_push_failed`. Set `EXPO_ACCESS_TOKEN` if your Expo project enforces push token authentication.

## Telegram

After deploying the API, configure `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET`. Register the webhook via Telegram's `setWebhook` pointing `url` to `https://<api-host>/channels/telegram/webhook` with matching `secret_token` and `allowed_updates` including `message` and `callback_query`.

Generate a one-time link code in Kipivo Bot settings and send `/kipivo_link <code>` from your Telegram account to the target DM or group chat. In group chats, only the linked account can dispatch tasks or act on approvals, while other members can view Bot replies and approval cards. When a diff is truncated, review and confirm inside Kipivo before approving a merge.
