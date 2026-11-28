# M12：MCP、外部连接器与 Skills 生态

> 前置条件：M8（Routines + Memory + IM）已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与边界红线**：
>
> - **Connectors（需凭证的外部应用）与 Skills（纯指令集/Playbook）分离**：连接应用不自动塞入一堆隐式指令。
> - **控制面绝不执行不可信第三方插件代码**：不安装会在控制面运行的第三方 hooks、本地任意命令或未审核脚本。
> - **账号级配置 + Workspace 级可见性**：用户添加的 MCP/Skill 默认可按 Workspace 选择可见范围（仅单空间时隐藏该选项）；Bot 自动创建的 Skill 仅限其所在 Workspace 可见，绝不跨用户或跨空间泄露私有上下文。

## 1. 目标

让 Bot 超越纯代码修改，能够通过标准 **MCP（Model Context Protocol）**、受控外部连接器（如 GitHub / Linear / Notion / 搜索）与可复用 Skills 协同完成研发与日常团队事务。

## 2. 交付清单

### 2.1 数据模型与后端编排（`packages/protocol` + `apps/api`）

- 新增业务表（应用层 UUIDv7，Drizzle `db:generate` 生成迁移）：
  - `mcp_servers`：`id, owner_id, name, transport ('streamable_http' | 'sse'), endpoint_url, encrypted_headers?, availability ('all_workspaces' | 'selected'), created_at`
  - `connections`：`id, workspace_id, provider, account_label, encrypted_credentials, status, created_at`
  - `skill_scopes` / 扩展 M8 的 `skills` 表：区分用户级（可选全部/指定 Workspace）与 Bot 生成级（锁定单 Workspace），以及每 Bot 的启用开关 `bot_capabilities`。
- 在 `apps/api/src/agent/` 中将 MCP 工具与连接器工具统一暴露给 M7 的 `BotRuntime`（Pi）：
  - 工具调用前一律经过 M7 的审批策略（`ask / auto / never` + `allow / block` 精确列表）；
  - 外部网页/邮件/连接器返回的文本标记为不可信外部输入，绝不可绕过审批或篡改系统指令；
  - 对 MCP 端点实施 SSRF 防护（禁止解析到回环/内网私网地址，开发测试模式除外）。

### 2.2 前端管理界面（`packages/blocks` + `apps/web` + `apps/desktop`）

- **Integrations / MCP 管理页**：
  - 精简表单原则：默认只展示连接所需的必填字段和一句简短说明，高级参数收进单一可展开的 Advanced 区域；
  - 支持测试连通性、查看暴露的工具列表、按 Bot 开关启用状态。
- **Skills 管理页**：支持新建/编辑/删除 Skill，按 Workspace 管理可见性。

## 3. 验收标准

1. `apps/api` 单测覆盖：MCP 工具发现与调用（mock HTTP）、SSRF 私网地址拦截、跨 Workspace / 跨用户可见性隔离、工具调用触发 `ask` 审批与 `block` 拒绝。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
