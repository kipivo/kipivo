# Kipivo

Kipivo 将任务派给本机 runner，由控制面汇集执行事件、检查结果和 Diff，供用户审核并决定是否合并。

## 本地开发

使用 `package.json` 中锁定的 Bun 版本、`rustup` 和 Docker Compose。Rust 工具链及 `rustfmt`、`clippy` 由 `rust-toolchain.toml` 指定。

```sh
bun install --frozen-lockfile
bun run lefthook install
docker compose up -d --wait
bun run db:migrate
bun run check
KIPIVO_DEV_LOGIN=1 bun run dev
```

PostgreSQL 17 和 Redis 7 只监听本机。PostgreSQL 的开发用户名、密码和数据库名均为 `kipivo`。`bun run check` 使用这两个服务运行控制面集成测试。运行 `docker compose down` 停止服务，数据库数据留在命名卷中。

- [API 本地配置和接口](apps/api/README.md)
- [工程约束](AGENTS.md)
- [架构](ARCHITECTURE.md)
- [执行计划](PLAN.md)

## 组件实验室

```sh
bun --filter @kipivo/ladle dev
bun --filter @kipivo/ladle build
```

Ladle 默认监听 `http://localhost:61000`，使用仓库中的协议 fixtures。通过 Workbench 故事切换运行与审核状态，用实验室顶部切换中英语言，用 Ladle 工具栏切换主题。

共享 SDK 的接入方式见 [Client SDK](packages/client/README.md)。
