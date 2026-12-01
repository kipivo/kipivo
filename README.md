# Kipivo

Kipivo 将任务派给本机 runner，由控制面汇集执行事件、检查结果和 Diff，供用户审核并决定是否合并。

## 安装 CLI（macOS / Linux）

公开分发仓库发布后，将命令中的 `OWNER/DISTRIBUTION` 替换为该仓库，将 `cli-v0.1.0` 替换为对应的 CLI tag。

```sh
curl -fsSL https://github.com/OWNER/DISTRIBUTION/releases/download/cli-v0.1.0/install.sh | sh -s -- OWNER/DISTRIBUTION cli-v0.1.0
```

发布时沿用自托管文档中的 `KIPIVO_RELEASE_REPOSITORY` 和 `KIPIVO_RELEASE_TOKEN`。

遇到 Runner 连接或本机配置问题时，用 `kipivo doctor --json` 生成脱敏诊断，用 `kipivo logs --follow` 查看守护进程日志。日志时间戳为 UTC Unix 毫秒。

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
- [自托管与签名发布](infra/selfhost/README.md)
- [设计系统](DESIGN.md)
- [执行计划](PLAN.md)
- [Client SDK 接入](packages/client/README.md)

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。
