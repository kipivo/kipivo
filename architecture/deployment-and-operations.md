# 部署与运维

[架构总览](../ARCHITECTURE.md)

## 用量与运维

- `usage.summary` 与 `GET /api/workspaces/:workspaceId/usage.csv` 使用现有 Workspace 成员鉴权。成员可查自身用量，所有者和 Maintainer 可查工作区聚合。对账按 UTC 日、周、月汇总。账号、工作区与 Credits 阈值通知通过站内通知唯一键按账期去重，并沿用 Expo Push。
- Web `/ops` 与控制面运维 API 只授权经验证且邮箱命中 `KIPIVO_OPS_ADMIN_EMAILS` 的正式会话。运维查询使用元数据与聚合字段白名单。全部运维写入在同一事务追加带原因的 `ops_audit_logs` 审计记录。审计拒绝应用侧修改和删除。
- 新注册的本机 Runner 在 `runners.registered_by_user_id` 记录注册人，账号删除时外键置空。账号冻结事务销毁正式会话，保存短时会话摘要用于拒绝冻结凭证，并标记 Runner Token 已吊销。冻结凭证访问 RPC 或 Runner WebSocket 返回 `403`。提交后通过 Redis 断开受影响的在线 Runner。
- 冻结时隔离个人空间中的全部 Runner、跨空间由该用户登记的本机 Runner，以及其拥有 `owner` 或 `maintainer` 权限的团队空间内归属未知的旧本机 Runner。仅为 `member` 的团队空间不因此隔离旧设备。团队共享 Sandbox 不受该账号冻结连带销毁。审计记录包含受影响的 `runnerIds`。解冻后重新认证，已吊销的 Runner Token 需由未冻结的 `owner` 或 `maintainer` 重新登记。
- API 和 Web 的结构化请求日志使用 evlog，日志按固定字段构造。配置 PostHog、OTLP 或 SLO Webhook 后，才向相应服务发送有界脱敏事件。客户端诊断由用户显式打开，走控制面诊断端点，不上传原始错误消息、绝对路径或工作区内容。

### 健康检查与指标

`GET /healthz` 并发检查 PostgreSQL 和 Redis，最多等待两秒。该端点公开，禁用缓存，仅返回依赖是否就绪。独立的 `GET /metrics` 仅在配置 `KIPIVO_METRICS_TOKEN` 后启用，校验 Bearer 凭证并返回聚合 Prometheus 指标。Railway 和自托管公网 Caddy 均返回 `404`。

## 自托管与桌面分发

生产部署由 Caddy 提供同源 HTTPS。Web 使用 Nitro 的 Bun preset 打包 TanStack Start SSR 和静态资源，直接从 `.output` 启动。控制面使用原生 `Bun.serve` 承载 API、SSE 和 Runner WebSocket，并通过独立迁移服务管理数据库。数据库、Redis 和附件目录保留在私有容器网络与持久卷内。公网 `/healthz` 检查控制面的网络依赖，`/readyz` 额外检查当前运行所需的业务表结构。Railway 网关用独立的 `/gateway-healthz` 探活，Web 服务在私网通过自身的 `/healthz` 探活。请求与关键安全操作以 JSON 输出，按请求、工作区和 Run 的 ID 关联。

Desktop 发布工作流将安装包上传到公开分发仓库的草稿 Release。客户端只接受 HTTPS 更新并用编译时公钥验证软件包。Windows 客户端连接远程 Runner，内嵌 Runner 保留 Unix 的文件权限和进程组隔离。三端本机控制面配置和部署步骤见 `infra/selfhost/README.md`。

## 移动端分发

Mobile 使用 `expo-updates` 从 EAS Update 获取与平台、构建渠道和原生指纹匹配的 JS 与资源更新。原生依赖、构建配置、iOS 审批委托源码或构建时的控制面 origin 变更后，需要发布匹配的新安装包。App 冷启动时在后台检查更新，离线时可从缓存或内置 bundle 启动。渠道和发布步骤见 [移动端 README](../apps/mobile/README.md#ota-更新)。
