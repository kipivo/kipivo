# Kipivo

Kipivo 将任务派给本机 runner，由控制面汇集执行事件、检查结果和 Diff，供用户审核并决定是否合并。

## 本地开发

使用 `package.json` 中锁定的 Bun 版本、`rustup` 和 Docker Compose。Rust 工具链及 `rustfmt`、`clippy` 由 `rust-toolchain.toml` 指定。

```sh
bun install --frozen-lockfile
bun run lefthook install
bun run check
cargo run -p kipivo-cli
```

需要本地 PostgreSQL 17 和 Redis 7 时，运行 `docker compose up -d --wait`。两个服务只监听本机，PostgreSQL 的开发用户名、密码和数据库名均为 `kipivo`。运行 `docker compose down` 停止服务，数据库数据留在命名卷中。

- [工程约束](AGENTS.md)
- [架构](ARCHITECTURE.md)
- [执行计划](PLAN.md)
