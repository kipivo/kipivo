# Kipivo API

从仓库根目录运行 `docker compose up -d --wait` 和 `bun run db:migrate`。运行 `KIPIVO_DEV_LOGIN=1 bun run dev` 启动本地控制面，默认地址为 `http://127.0.0.1:3000`。

| 环境变量                                    | 用途                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------- |
| `DATABASE_URL`                              | PostgreSQL 连接地址，默认 `postgres://kipivo:kipivo@127.0.0.1:5432/kipivo`。            |
| `REDIS_URL`                                 | Redis 连接地址，默认 `redis://127.0.0.1:6379`。                                         |
| `HOST` / `PORT`                             | 服务监听地址和端口，默认 `127.0.0.1` / `3000`。                                         |
| `BETTER_AUTH_URL` / `BETTER_AUTH_SECRET`    | Auth 的公开地址和会话密钥。生产环境需要 HTTPS 和独立生成的密钥。                        |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth 应用凭证。OAuth 回调地址为 `${BETTER_AUTH_URL}/api/auth/callback/github`。 |
| `KIPIVO_DEV_LOGIN`                          | 非生产环境下设为 `1` 以启用 `POST /api/auth/dev-login`，请求体为 `{"username":"dev"}`。 |
| `RUNNER_LOST_GRACE_MS`                      | runner 断线宽限期，默认 10 分钟。                                                       |

- `/rpc` 使用 [共享 oRPC 契约](../../packages/protocol/src/rpc.ts)。用户使用 Better Auth 会话 Cookie 或签名 Bearer 凭证。`binding.link` 使用 `runner_token`。
- `GET /sse?topic=workspace:<id>&topic=run:<id>` 接受多个 `topic` 参数。`invalidate` 事件的 `data` 只包含 topic。`listEvents({runId, afterSeq})` 每页最多 500 条，按连续持久化的游标读取。
- `/ws/runner` 使用 `Authorization: Bearer <runner_token>`。首条消息为 `hello`，连接后每 15 秒发送应用层 `ping` 以维持在线 TTL。消息样例见 [WS fixtures](../../packages/protocol/fixtures/ws-messages.json)。
- 设备登录通过 `POST /api/auth/device/code` 提交 `client_id: "kipivo-cli"` 和 `runner_name`。浏览器打开返回的 `verification_uri`，登录后输入终端显示的 `user_code` 并确认。客户端按响应的 `interval` 轮询 `POST /api/auth/device/runner-token`，发送同一个 `client_id`、`device_code` 和 `grant_type: "urn:ietf:params:oauth:grant-type:device_code"`。成功响应包含 `runner_id` 和一次性签发的 `runner_token`。

`bun run check` 或 `bun --filter @kipivo/api test` 会创建并清理独立的临时测试数据库。使用其他测试服务时，可设置 `TEST_DATABASE_URL` 和 `TEST_REDIS_URL`。测试 PostgreSQL 凭证需要建库权限。

## Bot 运行时

Bot 默认通过本机 Runner 执行。可以在 Bot 设置指定首选 Runner。该 Runner 离线时，派给它的 Run 会等待重连。

同时设置 `KIPIVO_BOT_API_KEY` 与 `KIPIVO_BOT_MODEL` 即可启用云端对话。`KIPIVO_BOT_BASE_URL` 可指定兼容端点，默认使用 `https://api.openai.com/v1`。云端模型由控制面部署统一配置，工作区可按 Bot 选择运行时。云端 Bot 可读取授权的记忆、Skill 和自身 Run 的文本产物。派生后台 Run 时，控制面执行 Space 的审批规则。

## 移动端推送

完成迁移后，移动端可通过带用户会话的 oRPC `pushTokens.register` 和 `pushTokens.unregister` 维护设备。Run 提交到 `awaiting_review` 或 `failed` 状态后，API 向工作区所有者的 Expo 设备发出包含 `task_id` 和 `run_id` 的通知。发送错误记录在 `expo_push_failed` 日志中。需要校验访问令牌的 Expo 项目应在 API 环境设置 `EXPO_ACCESS_TOKEN`。

## Telegram

部署 API 后设置 `TELEGRAM_BOT_TOKEN` 和 `TELEGRAM_WEBHOOK_SECRET`。通过 Telegram Bot API 的 `setWebhook` 将 `url` 指向公开的 `https://<api-host>/channels/telegram/webhook`，`secret_token` 使用相同的 webhook 密钥，`allowed_updates` 包含 `message` 与 `callback_query`。

在 Kipivo 的 Bot 设置中生成一次性绑定码，再用自己的 Telegram 帐号向目标私聊或群聊发送 `/kipivo_link <code>`。群聊内只有完成绑定的帐号能给 Kipivo Bot 派活和审批。群聊成员可以看到该频道的 Bot 回复与审批卡片。Diff 截断时，请在 Kipivo 中查看并确认后再批准合并。
