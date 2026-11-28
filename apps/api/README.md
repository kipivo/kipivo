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
