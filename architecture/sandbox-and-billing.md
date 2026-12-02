# 云端 Sandbox 与计费

[架构总览](../ARCHITECTURE.md)

## Sandbox Computer 与浏览器接管

- 控制面在 `apps/api` 通过 `SandboxProvider` 管理持久 Computer。Docker 开发适配器为每个 Computer 使用独立容器和命名卷，Team Computer 按 Space 共享，Private Computer 绑定到同一 Space 中的单个 Bot。容器由控制面登记专用 Runner 和令牌，Runner 握手的 `kind` 只声明类型，由认证后的数据库记录校验。项目准备走 Provider 的独立接口，Agent 执行仍走原有 `run.start` 协议、仓库校验与审批链路。
- 浏览器由容器内的受控进程独占。人工端通过控制面鉴权访问画面和输入，Agent 经容器工具观察和操作。浏览器进程串行处理写入与接管租约，租约交还或超时后要求 Agent 重新观测页面。受控工具发现登录、CAPTCHA、Passkey 或支付步骤时向控制面请求 `human_takeover` 帮助，由对话卡片及移动端推送引导工作区所有者接管。

- Fly Machines 适配器使用专用 App 内按 Computer 标识管理的微虚拟机和加密持久化卷。云端实例不注册公开服务。控制面只调用内置的配置、项目准备、浏览器和计费租约操作。敏感输入与返回通过应用层加密传输，Runner 凭证留在受保护的 guest 凭证目录，不进入云实例配置、参数和日志。
- 云实例启动前先提交 Credits 预扣。Guest 在短时计费租约到期后自行关闭，即使控制面不可达。续期需要再次校验配额与余额。状态和 Runner 协议沿用既有流程。

## 托管计费与 Credits

- 自托管未配置托管能力和计费时，现有 Runner、模型和上传流程保持可用。BYOK 模型调用仅统计用量，托管模型与云 Sandbox 按 Workspace 计费。
- 月度赠送绑定订阅账期，到期失效。Stripe 续订付款成功后按账期幂等发放。充值永久保留，降级后仍可使用。
- Credits 原子预扣与结算按 FEFO 使用当期月赠、限时赠送和永久充值额度。限时赠送内部按到期时间排序。预扣释放退回原额度桶，过期额度保持失效。退款按原充值流水核减。已消费的退款部分在原额度桶记录应扣差额，并计入工作区可用额度，其他额度桶的来源和到期日保持原值。

- `billing_plans` 与 `subscriptions` 管理工作区配额及 Stripe 订阅。`credit_buckets` 保存额度来源和可用余额，`credit_reservations` 保留原扣款分配，`credit_ledger` 追加记录余额变更。所有计费写入按工作区事务锁串行化。`model_pricing` 记录生效时间与分项价格，计量明细进入 `usage_ledger`。金额以整数微美分保存。
- Stripe Webhook 使用 `POST /api/stripe/webhook` 的原始请求体验签，事件 ID 与业务来源双重去重。Checkout 与 Customer Portal 仅允许空间所有者操作，重定向使用控制面配置的 Web Origin。

## 模型凭证与硬预算

模型凭证由账号拥有，控制面使用 `KIPIVO_CREDENTIALS_SECRET`（部署兼容值为 `BETTER_AUTH_SECRET`）以 AES-256-GCM 加密，按账号与凭证 ID 绑定。自定义模型地址走 MCP 共享的出站网络校验。工作区字段可覆盖账号默认模型、思考深度和审批模式。账号与工作区费用上限同时生效。

`scripts/rotate-encryption-key.ts` 使用 `OLD_KIPIVO_CREDENTIALS_SECRET` 与 `NEW_KIPIVO_CREDENTIALS_SECRET` 在一个事务中轮换模型、MCP 与 Webhook 密文。MCP 读取兼容曾使用 `BETTER_AUTH_SECRET` 写入的旧密文。轮换前暂停控制面写入，完成后更新控制面主密钥并重启。

BYOK 预设覆盖 OpenAI、OpenRouter、Anthropic 原生及兼容端点、DeepSeek 与自托管 OpenAI-compatible／Ollama 网关。自定义端点须提供有效凭证并满足既有 HTTPS、DNS 和公开地址校验。控制面拒绝私网和回环地址，本期不提供 Runner 推理代理。

每次 Cloud Bot 模型请求前，控制面持有账号事务锁，按模型上下文和输出上限预留估算费用。收到模型用量后，输入（含缓存 token）与输出 token 按配置的每百万 token 美分费率结算，成功但缺少用量回报时按预留金额结算，失败且无有效用量时释放预留。全局维护周期回收超过 15 分钟仍未结算的孤儿预留。日和月按 UTC 计算。配置预算时缺少费率会拒绝推理。单轮连续工具调用和相同参数的重复调用各有独立上限，费用与循环熔断在所有审批模式下生效。
