# Bot 的 MCP 工具

在「我的 Bot → 更多工具 → Bot 扩展 → MCP 工具」中连接已运行、可信的本机服务。填写服务名称和地址，点击「连接并发现工具」。安装只登记这个 Bot 的连接和工具目录，不会下载安装包、执行 shell 或启动服务。当前支持 [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)，地址限 `http://127.0.0.1:1024–65535/路径`，不可包含凭据、查询或片段，不跟随重定向。配置页只接受这种 HTTP 地址。

- 每个 Bot 单独授权。只允许标记为 `annotations.readOnlyHint=true` 的非命令工具。服务端提供的只读提示并非沙箱，工具实际使用服务自身的系统权限，必须信任服务。目录限 64 个工具和单页响应。刷新配置会撤销此服务上的全部授权及待确认请求。
- 点击「允许逐次审批调用」后填写 JSON 参数，预览、检查地址和参数，再点击「仅批准并发送这一次」。只支持简单字符串、数字、布尔值与 null，禁止嵌套参数和命令、凭据信息。请勿传入敏感内容。工具调用使用 PolicyEngine 和一次性审批摘要，每次调用都需明确批准。不会自动向工具附加本地文件或上下文，不会自动把结果交给模型。
- 单次确认在两分钟内有效。配置、工具目录或参数变化会阻止执行。Core 重启会取消待批准请求，未完成的请求会记录结果不明，不会重放。调用记录仅保留服务、工具、时间、状态与摘要等元数据。结果只返回给请求者，最多显示 8192 字符。

以上规则适用于手动调用。如要让模型在对话内发现和请求调用工具，请另行开启 [Bot 扩展权限](bot-extensions.md)。对话内需要逐次确认，确认后的结果将发送给对话模型。

## CLI 操作

```sh
kipivo bot mcp install --bot "$BOT" --server docs --endpoint http://127.0.0.1:8000/mcp --confirm
kipivo bot mcp list --bot "$BOT"
kipivo bot mcp permissions --bot "$BOT" --server docs --version "$VERSION" --allow search --confirm
# 采用权限更新后返回的新版本。invoke 要原样复用 preview 的参数。
kipivo bot mcp preview --bot "$BOT" --server docs --version "$NEW_VERSION" --tool search --args '{"query":"overview"}'
kipivo bot mcp invoke --bot "$BOT" --server docs --version "$NEW_VERSION" --tool search --args '{"query":"overview"}' \
  --id "$CALL_ID" --digest "$DIGEST" --confirm
kipivo bot mcp history --bot "$BOT"
kipivo bot mcp remove --bot "$BOT" --server docs --version "$NEW_VERSION" --confirm
```

使用 `permissions --allow none` 撤销全部权限。逗号分隔的 `--allow name1,name2` 会替换当前工具列表。重新安装同名服务须提供当前 `--version`。使用 `cancel --bot "$BOT" --id "$CALL_ID" --digest "$DIGEST"` 撤销待批调用。
