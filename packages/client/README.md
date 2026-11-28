# Client SDK

- 从 `@kipivo/client` 导入 `createTransport`，使用类型化 RPC 或通过宿主 `fetch` 打开 SSE。`baseUrl` 是控制面基址。Cookie 模式使用 `credentials: "include"`，Bearer 模式在每次请求时调用 `getToken`。
- 从 `@kipivo/client/react` 导入 `useKipivoClient` 和业务 hooks。在 TanStack `QueryClientProvider` 下传入引用稳定的 SDK 配置，每个登录会话使用独立的查询缓存。`createKipivoClient` 也可接收现有 `QueryClient`，直接提供查询选项和订阅。
- 通过 `useRealtime` 订阅一个工作区以及具体的、用户有权访问的运行 ID。服务端允许每条连接最多 32 个 topic（包含工作区）。将 AppState 或浏览器可见性事件包装为 `onForeground(refresh)`，并返回清理函数。活跃查询在连接成功或回前台时补刷，运行事件沿上次缓存的 `seq` 续读。
- 宿主需提供标准 Fetch 请求和响应类型，以及支持流式 `Response.body` 的 `fetch`。SSE 读取用到 `ReadableStream` 和 `TextDecoder`；由宿主补齐运行时缺失的标准 API。
- 工作台的 `CommandBar` 回调提供项目、执行器、模型和 prompt。接入真实控制面时先调用 `tasks.create`，再将返回的 `taskId` 传给 `runs.create`。如果第二步失败，可保留 `taskId` 单独重试创建运行。
