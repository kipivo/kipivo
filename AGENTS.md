# Kipivo 工程约束

- `packages/` 固定为 `protocol`、`client`、`i18n`、`ui`、`blocks` 五个包。DB、Auth 和 Redis 内聚在 `apps/api`。根 Cargo workspace 仅包含 runner 和 CLI，显式排除 `apps/desktop/src-tauri`。
- `protocol` 和 `client` 禁止使用 Node、Bun 或 DOM 专属 API。`client` 只使用宿主注入的 `fetch`，禁止使用 `EventSource`。`ui` 只面向 Web，Tailwind v4 `@theme` tokens 留在包内。`apps/mobile` 禁止依赖 `ui`。`blocks` 通过 `HostProvider` 获得平台能力，禁止硬编码 `if (isDesktop)` 等平台分支。
- Rust 禁用 `napi-rs`。业务代码优先使用 `String`、`Arc` 和 `.clone()`，避免复杂生命周期。模型或 Agent 厂商名只允许出现在 executor 适配器中。
- 所有 `runs` 状态转移都走 `apps/api` 的 `transitionRun()`，用 `WHERE status = :from` 条件更新。修改任意 Runner WS 消息时同步更新 `packages/protocol/fixtures/ws-messages.json`，并确保 TS（Zod）校验和 Rust（serde）双向测试通过。
- 按 [PLAN.md §3.4](PLAN.md#34-本机安全边界与合并规则) 执行本机操作。`run.start` 禁止携带命令、环境变量或路径，服务端下发消息禁止新增可执行字段。检查配置必须从 `base_sha` 读取 `.kipivo.toml`。`local_path` 只能由 runner 解析本机配置，并在执行前校验目录和 Git remote。Worktree 放在 `~/.kipivo/worktrees/`。为 run 和检查分别设置超时，超时终止整个进程组，并截断输出。Executor 环境变量遵循白名单，禁止传入 `runner_token`。
- `bun run check` 是本地和 CI 的质量门禁，只能增强。提交前确保全量检查通过。
