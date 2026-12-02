# Monorepo 与客户端

[架构总览](../ARCHITECTURE.md)

## Monorepo 依赖与职责

- `protocol` 是 TS 契约的唯一来源，包含 oRPC contract、Zod schema、错误码、状态转移表和 Runner WS fixtures。`client` 提供平台无关的 SDK、SSE 失效监听和 TanStack Query hooks。两者都禁止使用 Node、Bun 或 DOM 专属 API，共享包按源码直接引入。
- `i18n` 管理三端文案和协议错误码映射。`ui` 管理纯 Web 原子组件与 Tailwind v4 `@theme` tokens。`blocks` 组合控制台业务区块，通过 `HostProvider` 获得平台能力。Mobile 使用原生 UI，复用 `protocol`、`client` 和 `i18n`。
- Web 和 Desktop 的下拉选择复用 `@kipivo/ui` 的 Base UI Select 或 DropdownMenu。表单通过 Select 的命名输入提交；`.oxlintrc.json` 禁止这两端及其共享 UI 源码使用原生 `<select>`。
- Web 承载官网、浏览器登录及控制台。Desktop 是 Tauri 2 薄壳，复用控制台，负责系统集成和守护进程生命周期。Mobile 优先覆盖原生使用路径，从新建 Bot、派任务到接收通知、查看结果和审批。组件与业务区块在 Web 控制台中验证，避免维护独立预览应用和第二套 Vite 工具链。
- `docs` 是位于仓库根目录的独立静态文档站（`https://docs.kipivo.com`），与主站统一使用 TanStack Start + Vite + Tailwind v4 技术栈，并集成 Fumadocs（`fumadocs-core`、`@fumadocs/base-ui`、`fumadocs-mdx`）进行 MDX 渲染、静态预渲染（SSG）与客户端离线全文搜索，提供 `/en/...` 与 `/zh/...` 双语文档。拆分为独立应用的原因：文档随功能演进持续增长且以 MDX 内容为主，独立为静态子域后可零服务端运维部署，不增加自托管与 Railway Web 容器的体积和构建负担，也不触发控制面与 E2E 回归；`docs` 不引用 `blocks`、`client`、`protocol` 或 `apps/api`，并在 `.oxlintrc.json` 强制校验。
- Web 和 Desktop 分别维护 TanStack Start 文件路由。`src/routes/(auth)/route.tsx` 定义登录布局，`src/routes/(console)/console/route.tsx` 管理控制台布局与会话。两端使用相同的 `/console` 入口、`/console/workspaces/$workspaceId/...` 路径与 UUIDv7 参数校验。既有工作区书签和通知链接重定向到规范路径，保留查询参数和片段。`blocks` 提供控制台视图、`ConsoleHost` 和导航接口，两端注入会话、平台能力与路由适配器。业务数据通过 `client` 访问 API。Web 由 Start 渲染官网与法务页并处理浏览器登录与原生客户端的 PKCE 授权页。Desktop 使用 SPA Mode，将预渲染的 `dist/client/index.html` 与同源静态资源打包进 Tauri，原生调用在客户端 hydration 后启动。
- `apps/api` 是 Bun 控制面，在应用内管理 Auth、RBAC、业务查询、事务编排和 Redis。PostgreSQL 持久化业务状态，Redis 负责在线 TTL 与实时失效信号。所有用户查询和变更均校验 workspace 归属。
- `crates/cli` 和 `crates/runner` 构建为单一 `kipivo` 二进制，常驻模式为 `kipivod`。Runner 管理 WS、worktree、executor、检查、Diff 和本地事件 spool。Desktop 的 `src-tauri` 独立于根 Cargo workspace。
- **共享包三层准入原则**：新增包须有 ≥2 个真实使用方或明确的依赖、体量隔离需求，并明确归属以下一层：
  1. **纯平台无关层**（`protocol`、`client`、`i18n` 等）：零 Node/Bun/DOM 依赖，三端与 API 通用；
  2. **Web 专属渲染层**（`ui`、`blocks` 及后续领域渲染包）：仅给 Web/Desktop 消费，`apps/mobile` 严禁依赖，并在 `.oxlintrc.json` 强制校验。
  3. **服务端基础层**（`db`）：`@kipivo/db` 为控制面、迁移任务和服务端测试工具提供 Bun SQL 连接工厂、Drizzle schema 和迁移历史。应用决定连接生命周期。数据库生成和迁移由 `bun --filter @kipivo/db db:generate` 和 `bun --filter @kipivo/db db:migrate` 执行。

## 环境配置

`@kipivo/env` 是服务端基础层的纯 Zod 解析器，由 DB、API 与 Web 服务端共用。各调用方在自己的 `env.ts` 声明 schema，通过显式输入读取已声明的变量。错误仅包含字段名。API 在初始化依赖前解析配置，将结果传给业务模块。数据库迁移只解析数据库配置。Web 运行时配置经 TanStack Start 的服务端入口读取，浏览器与 Mobile 分别通过显式的 `VITE_*` 和 `EXPO_PUBLIC_*` 字段获取公开配置。测试通过普通对象传入配置。部署变量按自托管与 Railway 文档配置。

## 控制面 HTTP 与客户端

`createHttpApp` 接收已初始化的依赖并装配 Hono 路由。Bun 监听器提供可信代理地址、流式响应超时配置和 Runner WebSocket 升级。oRPC 契约记录调用方身份和限流类别，业务权限继续由 API 校验。Run 服务负责查询、创建与派发，并在提交事务后发出失效通知和唤醒 Runner。TypeScript SDK 在 React Query 之外提供 Run 事件分页和跟踪，通过 SSE 失效通知和 RPC 游标恢复进度。

## 客户端路由与国际化

`i18n` 使用 Paraglide 从英中 JSON 生成消息函数，Turbo 在三端构建和检查前编译。各宿主通过独立的 `LocaleProvider` 决定语言，消息显式接收 locale。Web 从当前请求的 Cookie 和 `Accept-Language` 初始化，Desktop 由宿主持久化，Mobile 默认跟随系统语言。

Web 和 Desktop 通过 `ui` 复用文档壳的跳转链接、未找到提示和语言页脚。Web 的 `(auth)` 与 `(console)` 布局挂载浏览器会话和语言偏好控件。`(marketing)` 与 `(docs)`（法务页 `/$lang/privacy`、`/$lang/terms`）使用路由参数选择语言，无需加载会话；Web 的 `/docs` 与 `/$lang/docs` 保留兼容跳转，直接重定向到独立文档站（默认 `https://docs.kipivo.com/{locale}`，可通过 `KIPIVO_DOCS_URL` 覆盖）。Web 的 `/` 始终服务公开落地页，已登录访客访问 `/` 不再被强制重定向至 `/console`（避免登录后无法回看官网、下载入口和安装命令）；首页移除内联登录卡片，让访客直接浏览公开内容。未登录时导航和页尾操作链接指向独立认证页，已登录时提供进入 `/console` 的链接。已登录响应返回 `Cache-Control: no-store`，且不预取工作区数据。浏览器完成登录或直接访问 `/console` 时，入口优先自动跳转至默认工作区（`isPersonal` 个人工作区，缺失时取列表首个；Web 服务端预取工作区列表后直接重定向以消除中间选择页，Desktop 与客户端导航加载后替换跳转，工作区为空或预取失败时回退到工作区页，切换与新建通过侧栏 `WorkspaceSwitcher` 完成）。无论是否登录，访问落地页、法务页和登录页均无需下载控制台交互代码或 RPC 客户端。Desktop 的 `/` 继续直接进入控制台入口。

## 移动端通知与离线状态

- Android 已订阅进度的设备收到只含 Run、Task 和 Workspace 标识的通知信号，经当前会话重新读取 Run 后更新持久通知。Mobile 在账号和 Workspace 范围内缓存最近查看的任务与 Diff，并保留派活和打回草稿。草稿联网后由用户提交，注销清除本机副本。
