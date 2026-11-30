# M16C：本机 `kipivod` 滚动日志与 `kipivo doctor / logs` 诊断命令

> **执行顺序**：Wave 1 · 第 3 个（紧接 M16B 之后；**建议在完成 M16C 后先执行 [release-beta.md](release-beta.md) R1–R4 真机实测与公开 Beta，再进入 Wave 2**）。
> **前置条件**：M16B 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与边界红线**：
>
> - 本里程碑仅改动 `crates/runner` 与 `crates/cli`，不改控制面 Schema、不引入新共享包、不使用 `napi-rs`。
> - 滚动日志、`kipivo doctor` 与 `kipivo logs` 的输出**严禁包含 `runner_token`、Authorization 头、环境变量明文或用户源码 Diff 正文**；所有凭证仅允许展示 `token_prefix` 或脱敏状态。
> - 日志目录及文件在 Unix 平台上强制收紧权限（`0700` 目录 / `0600` 文件），且限制总占用空间，避免长期常驻撑爆磁盘。

## 1. 目标

在进入真机 Dogfooding 与公开 Beta 分发前，为本机引擎 `kipivod` 补齐持久化滚动日志与一键排障命令，让外部用户在遇到连接、权限、Git Remote 或 ACP 执行器问题时能在 10 秒内定位原因或导出脱敏诊断报告。

## 2. 交付清单（施工级明细）

### 2.1 `crates/runner` 本机滚动日志（`crates/runner/src/logging.rs`）

- 将 `kipivod` 运行期关键生命周期事件（启动、单实例锁获取、WS 连接/重连/断开、`hello`/`welcome` 协议协商、Run 接收/状态完成/清理、合并前检查失败原因）以结构化行格式（UTC 时间戳 + level + target + message）写入 `~/.kipivo/logs/daemon.log`（同时兼容前台运行时向 stderr 输出）。
- **硬上限与轮转策略**：
  - 单文件上限默认 `5 MiB`，最多保留 `5` 个历史轮转文件（`daemon.log.1`..`daemon.log.5`，总占用不超过约 `30 MiB`）；
  - 通过环境变量或配置函数允许测试注入小阈值与临时目录验证轮转与清理；
  - 统一经脱敏函数过滤，自动掩码形如 `Bearer ...`、`kip_...` 或 `runner_token` 值，确保绝不落盘明文凭证。

### 2.2 `crates/cli` 新增 `kipivo doctor` 与 `kipivo logs`（`crates/cli/src/`）

- **`kipivo doctor [--json]`**：
  - 逐项检查并输出清晰的 PASS / WARN / FAIL 摘要（支持 `--json` 便于贴进 GitHub Issue）：
    1. **版本与环境**：`kipivo` 版本、OS/Arch、`git --version`；
    2. **本机凭证与状态**：`~/.kipivo/credentials` 是否存在、Unix 权限是否为 `0600`、目标控制面 URL、脱敏 `runner_id`（严禁输出 `runner_token`）；
    3. **守护进程状态**：检测 `~/.kipivo/daemon.lock` 对应的 `kipivod` 是否在运行；
    4. **控制面连通性**：请求 `<api_url>/healthz`（带短超时如 3s），输出 HTTP 状态与延迟；
    5. **已绑定仓库健康检查**：遍历本机绑定配置，核对每个 `local_path` 是否存在、是否为合法 Git 仓库、以及 remote URL 与记录的 `repo_url` 是否一致；
    6. **可用执行器探测**：复用现有 executor 探测逻辑，列出本机检测到的 Coding Agent / ACP CLI 及其版本或缺失提示。
- **`kipivo logs [--lines N] [--follow]`**：
  - 读取 `~/.kipivo/logs/daemon.log` 末尾 `N` 行（默认 `100`）；
  - `--follow` 持续追踪新增日志行（正确处理日志轮转截断与 `Ctrl+C` 优雅退出）；
  - 日志文件不存在时给出友好提示（提示先运行 `kipivo daemon`）。

### 2.3 文档同步

- 在根 `README.md` 与 `infra/selfhost/README.md` 补充一行排障指引（`kipivo doctor` / `kipivo logs`）。

## 3. 验收标准

1. `crates/runner` 单测覆盖：
   - 日志达到上限后自动轮转并删除超额旧文件（总文件数与字节数不超限）；
   - 日志脱敏过滤器断言 `runner_token` 与 `Bearer` 凭证不会出现在落盘日志中。
2. `crates/cli` 单测覆盖：
   - `kipivo doctor --json` 在临时 home 目录 + mock HTTP `/healthz` 下输出合法 JSON，完整检查凭证权限、临时 Git 仓库绑定校验与断连告警，且输出字符串**绝对不包含**测试注入的明文 `runner_token`；
   - `kipivo logs --lines 10` 正确读取末尾行并在无日志文件时友好退出。
3. `cargo fmt --check`、`cargo clippy --workspace -- -D warnings`、`cargo test --workspace` 全绿。
4. `bun run check` 全绿。
