# Kipivo 架构

Kipivo 将任务派给 runner 执行，把执行事件、检查结果和 Diff 交给用户审核。控制面持久化任务、执行进度和审批意图，runner 负责在绑定的仓库中执行、检查和合并，客户端使用同一套协议读取结果。

## Monorepo 依赖与职责

箭头表示源码依赖方向，同层应用互不依赖。

```mermaid
flowchart TD
  shells["apps/web · apps/desktop"] --> blocks["packages/blocks"]
  blocks --> ui["packages/ui"]
  blocks --> i18n["packages/i18n"]
  blocks --> client["packages/client"]
  blocks --> protocol["packages/protocol"]
  docs["docs"]
  mobile["apps/mobile"] --> client
  mobile --> i18n
  mobile --> protocol
  client --> protocol
  i18n --> protocol
  api["apps/api"] --> protocol
  api --> db["packages/db"]
  tools["服务端脚本与测试"] --> db
  db --> protocol
  api --> env["packages/env"]
  db --> env
  webServer["Web 服务端与开发代理"] --> env
  cli["crates/cli"] --> runner["crates/runner"]
```

## 核心原则

- **控制面与执行分工。** `apps/api` 持久化业务状态、编排任务与审批。Runner 在已绑定的仓库中隔离执行并回传事件与产物。云端 Sandbox 复用 Runner 协议与审批链路。
- **工作区是授权边界。** 控制面按 Workspace 归属和角色校验读写、文件访问与实时订阅。Memory 提供参考上下文，工具调用与合并仍按工作区规则审批。
- **协议约束状态。** `protocol` 定义 TypeScript 契约与合法的 Run 状态转移。控制面通过 `transitionRun()` 处理并发状态更新，三端共享 API 契约。
- **本机决定执行位置与检查配置。** Runner 从本机绑定解析并校验仓库，从 `base_sha` 读取检查配置。控制面下发的 `run.start` 仅包含协议允许的字段。
- **共享包分层。** 共享包按平台无关、Web 专属渲染、服务端基础三层管理。新增共享包须有至少两个真实使用方或明确的依赖、体量隔离需求。

## Web 浏览器认证

公开首页 `/` 使用导航和页尾操作链接引导浏览器登录或注册。浏览器认证集中在无路径前缀的 `src/routes/(auth)/` 路由组（`/sign-in`、`/sign-up`、`/forgot-password`、`/reset-password`、`/two-factor`、`/desktop-sign-in`、`/mobile-sign-in`、`/oauth/consent`）。已登录访客仍可访问首页，并通过链接进入控制台。

## 专题文档

`architecture/` 存放仓库架构文档。公开产品文档由 `docs/` 中的独立 Fumadocs 站点发布。

| 专题                                                                   | 内容                                                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- |
| [Monorepo 与客户端](architecture/monorepo-and-clients.md)              | 应用与共享包职责、依赖准入、环境配置、客户端路由和国际化。      |
| [数据模型与存储](architecture/data-and-storage.md)                     | 核心数据表、工作区权限、文件与产物、数据导出、搜索和通知。      |
| [Bot 与自动化](architecture/bots-and-automation.md)                    | Bot 对话与执行、审批、子任务、Routines、Memory 和 IM。          |
| [Run 生命周期与 Runner 协议](architecture/runs-and-runner-protocol.md) | 状态转移、Runner WebSocket 消息、派发与续传、终端 Hook。        |
| [本机安全边界与合并](architecture/local-security-and-merge.md)         | 本机仓库绑定、Worktree 隔离、检查、合并策略与 Checkpoint 恢复。 |
| [客户端通信与身份认证](architecture/client-api-and-auth.md)            | RPC、SSE、语音转写、三端及 CLI 登录、限流与账号数据。           |
| [外部集成](architecture/integrations.md)                               | Webhook、Issue 同步、Prompt Links、MCP 与 Skill 导入。          |
| [云端 Sandbox 与计费](architecture/sandbox-and-billing.md)             | 持久 Computer、浏览器接管、托管订阅与 Credits、模型凭证及预算。 |
| [部署与运维](architecture/deployment-and-operations.md)                | 自托管、客户端分发、健康检查、用量、运维审计与可观测性。        |
