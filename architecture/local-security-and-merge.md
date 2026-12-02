# 本机安全边界与合并

[架构总览](../ARCHITECTURE.md) · [Runner 消息表](runs-and-runner-protocol.md#runner-主动反连控制面)

- `run.start` 只允许协议表所列字段，禁止传入命令、环境变量或路径。服务端下发的消息禁止新增可执行字段。
- `local_path` 只从 runner 本机配置解析。执行前确认目录存在，且 Git remote 与 `projects.repo_url` 一致。校验失败返回 `binding_invalid`。
- Unix Desktop 从「项目」页打开系统目录选择器。原生宿主核对当前账号、工作区与本机 Runner，再与 CLI 共用仓库校验、`binding.link` 和本机配置写入流程。WebView 只发起选择并接收结果，Runner 凭证始终由原生代码读取。
- Desktop 经 `HostProvider` 注入打开本机 Worktree 的能力。原生端只接收项目、Run 和分支标识，按已绑定的本机配置、验证后的 Git remote 和 Git worktree 清单解析位置。仅打开匹配的目录，使用本机选择的编辑器或默认文件管理器。
- Hook 配置只调用本机 `kipivo`，凭证由 CLI 自行读取权限为 `0600` 的文件。上报从固定字段构造，禁止转发终端输出、工具结果、环境变量、绝对路径或明文凭证。没有可信交互会话标志时直接旁路。Desktop 聚焦终端仅使用本机登记的应用和 TTY，通过 macOS Automation 选中对应会话。仓库批量绑定默认扫描用户选择目录下两层，CLI 可指定深度并复用逐仓库校验。
- 每个 run 在 `~/.kipivo/worktrees/<project_id>/<run_id>` 执行。检查以及 `[preview]` 的前后命令和图像匹配规则均来自仓库在 `base_sha` 上的 `.kipivo.toml`。前图在基准提交的独立工作树生成，后图在 Run 工作树生成。预览只上传工作树内的普通图像文件，执行及上传均受超时和限额保护。为 run 和单项检查设置超时，超时终止整个进程组，输出按上限截断。Executor 环境变量走白名单，严禁传入 `runner_token`。
- 项目可选 squash、rebase 或 merge，缺省 squash。非 squash 只派发给支持合并策略的 Runner。Diff Artifact 对所有 run（包括打回后生成的子 run）使用 `git merge-base default_branch head_sha` 作为基准。收到 `run.merge` 后，runner 先确认 run 分支头与审核的 `head_sha` 一致。
- 合并目标是 `local_path` 的主 checkout 上的 `default_branch`。要求 checkout 干净且当前位于该分支，否则返回 `checkout_dirty` 或 `not_on_default_branch` 并保持原状。squash 将审核快照压为一个提交，merge 保留分支历史，rebase 重放分支提交。Runner 在隔离工作树准备候选提交，再核对审核 SHA 和主 checkout 并快进默认分支。本机 Git 引用记录已准备的候选提交，支持安全重试。冲突时中止并恢复主 checkout 原状，返回 `merge_conflict`。
- 产出有效提交时，Runner 可将提交写入 `refs/kipivo/checkpoints/<run_id>`。恢复请求校验工作区归属与项目/Bot 活跃状态，并按原 Runner 定向发送。Runner 校验 Checkpoint 指向 `target_sha`，在 `kipivo/restore/<run_id>-<suffix>` 分支和隔离 worktree 恢复，保持主 checkout 和默认分支原状。控制面将恢复分支和 SHA 写入 Bot 对话系统卡片。
- Wave 2 交付仅使用本机分支与本机合并。远程 PR/MR 交付留在 Backlog RFC。
