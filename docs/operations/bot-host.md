# 个人 Bot 与自托管主机

创建 Bot 只需要名字。Core 会在本机为它建立独立工作区，保存设置、记忆、对话、授权、[检查计划](bot-plans.md)和[主动任务](bot-automations.md)。该工作区不会出现在常规工作台列表中。一个 Bot 可关联 0 至 32 个文件夹。同一目录可供多个 Bot 分别授权，它们各自拥有不同的项目 ID。Bot 之间不会共享聊天记录，但磁盘上的同一路径仍指向同一份文件。

## 登录账号与本机数据

桌面和 CLI 各自登录，登录同一账号且状态根目录相同时共用同一份数据。默认根目录是 `~/.kipivo`，可用绝对路径 `KIPIVO_STATE_DIR` 或 CLI 的 `--state-dir` 设置。请传入根目录，程序会自动追加 `users/<hash>`。hash 是登录返回的 `user.id` 原始 UTF-8 字节的 SHA-256 小写十六进制串。更换邮箱不影响原有数据。

- 每个账号独立保存 SQLite、工作树、运行记录、密钥、模型配置、浏览器资料、技能、设备身份、备份和诊断。草稿、工作区游标和上次选择也按账号区分。CLI 根目录的 `active-user.json` 只记录当前账号哈希，登录凭据存放在对应的用户目录。
- 切换账号会断开旧的桌面事件流并关闭原有 Bot 浏览器。CLI 换号会清除原 CLI 凭据。另一端的有效登录可以继续支持原账号的计划。已接受的任务可能仍在独立运行的 Core 上执行，切换前请单独取消不需要的任务。
- 本次 canary 使用新的 SQLite 基线和第 6 版工作区导出格式。旧基线不自动迁移。测试新版时可用 `KIPIVO_STATE_DIR` 指向新的绝对路径，保留原有数据目录。未归属账号的旧共享数据留在原位置，不会自动复制。升级后请重新登录和配置模型。不同的认证服务应使用不同的根目录，以免碰到相同的用户 ID。
- 这是应用内的数据分区。同一系统用户能直接访问的文件和用户显式选择的同一个项目目录仍然共享。多租户主机应为不同操作者创建独立系统用户。

## 桌面端

1. 登录后直接打开「我的 Bot」，选择「新建 Bot」。可设置头像、角色、模型、技能和执行环境。默认选择首个已有密钥的模型，否则选第一个配置。提问前需完成模型配置。
2. 打开「记忆」可手动保存或清除这个 Bot 的长期偏好。它在该 Bot 的会话与执行任务中生效。不要写入密钥。
3. 在「文件夹」中选择可信的 Git 根目录或普通文件夹，可另设显示名。默认只读，允许任务修改时需显式授权。单个 Bot 不接受重复或互相包含的目录。修改授权或解绑前请结束该目录正在运行的任务和检查。
4. 在对话中选定检索范围，输入问题。可填写精确搜索词，或开启智能检索，让本机从问题提取关键词和常见中英文术语。点击引用可查看对应版本的文件与行号，普通文件发生变化后需重新检索。未选目录也可问答。
5. 选择「转为任务」，核对唯一的可写目标、模型、[执行环境](bot-sandbox.md)和任务说明后确认。每轮回答最多发起一次任务。写入和编辑会显示脱敏后的改动预览，批准后再核对文件。内容已变或预览过大时需重新提交。Shell 只预览将执行的命令。可从对话查看状态、批准、拒绝或取消，点击运行进入工作台查看差异、检查和合并。Git 变更在独立工作树中，**普通目录的已批准更改直接写回本机**。
6. 「计划」可设每日、工作日或间隔检查。本机 Core 须在线，登录有效时才能自动检查。收起桌面可保留托盘，退出应用后如需持续服务请独立运行 `kipivo serve`。
7. 在[会话与记忆管理](bot-library.md)中使用模板、复制或停用 Bot，管理会话、草稿和不同范围的偏好。对话显示逐步生成的回答和执行工具状态。中间文本只在内存中保留到请求完成。
8. [协作目标](bot-jobs.md)支持自动规划、目标看板、进度简报、调整剩余步骤、安排多个 Bot 并行工作、只读审查和人工验收。
9. [知识库](bot-knowledge.md)可为选中的文件夹建立本地索引，核对命中的原文和版本，跨项目检索。
10. [主动任务](bot-automations.md)可以定时或在 Git HEAD 变化、指定文件变化、Kipivo 检查失败时向一个可写项目派发任务。保存后需单独确认启用，可能产生模型费用，工具审批仍然生效。
11. [独立浏览器](bot-browser.md)支持逐次确认后读取、截图、点击和填写，可暂停或手动接管。需要本机 Chrome 或 Chromium。

## 桌面快捷入口

在 Kipivo 窗口按 `⌘K`（macOS）或 `Ctrl+K`（Windows、Linux），也可以从托盘选择 **Bot Quick Access** 唤起主窗口。输入 Bot 名称、文件夹、模型或运行 ID，可用空格组合关键词。用方向键移动，回车打开，Esc 关闭。

- 进行中的任务按待审批截止时间优先排列。打开任务后在原工作区查看详情和审批。快捷入口只负责跳转，不能授权操作。
- 选择 Bot 会恢复上次对话和本地草稿，并聚焦输入框。不会自动发送消息。
- 仅在桌面已登录且 Core 已连接时可用。列表限定当前账号，隐藏已停用的 Bot。托盘不显示项目、对话和命令内容。

## CLI 本地运行

从源码运行时先按 [README](../../README.md) 构建，将下文的 `kipivo` 替换为 `node apps/cli/dist/index.js`。主机需要 Git、Node 24、对应平台的新版 `kipivod` 和配置好的模型。请在桌面设置或当前账号的 CLI 密钥库配置模型密钥。账号目录不使用系统共享的模型环境变量。

```sh
# 第一个终端。先登录，账号已有本机 Core 时跳过 serve
kipivo auth login
kipivo serve --runner-bin /path/to/kipivod
```

```sh
# 第二个终端。使用相同系统用户和状态目录
kipivo bot create --name Guide --instructions "回答时给出验证步骤"
kipivo bot list
# B 和 W 分别为创建结果的 id 和 workspaceId，W 只在发布、导出或使用工作台命令时需要
kipivo bot remember --bot "$B" --memory "用中文回答"
kipivo bot ask --bot "$B" --message "如何规划一次重构？"
kipivo bot bind --bot "$B" --root /absolute/path/to/docs
kipivo bot bind --bot "$B" --root /absolute/path/to/repo --access write
# T 为回答中的 threadId，省略 --thread 会新建会话
kipivo bot ask --bot "$B" --thread "$T" --message "这个函数在哪里定义？" --search "createBotAnswer"
kipivo bot ask --bot "$B" --thread "$T" --message "登录逻辑在哪里？" --smart-search
kipivo bot threads --bot "$B"
kipivo bot history --bot "$B" --thread "$T"
# P 为 folders 中可写项目的 id，TURN 为选定回答的 id
kipivo bot run --bot "$B" --project "$P" --turn "$TURN" --prompt "为该函数补充测试" --confirm
# 任务结束后可降级授权，或解绑
kipivo bot access --bot "$B" --project "$P" --access read
kipivo bot unbind --bot "$B" --project "$P"
```

- `bot update --bot "$B"` 支持 `--name`、`--avatar`、`--instructions`、`--model`、`--skills a,b` 和 `--environment local|container|remote`。技能名称见 `kipivo skills`，用 `--skills ""` 清空。切换环境只影响以后的任务，旧任务需要切回原环境才能继续检查。远端任务还须在 `bot run` 显式指定 `--environment remote`，每次 Shell 或检查会将经过过滤的目标快照交给受信任的 Docker 主机。
- `bot ask` 默认选取全部关联目录，可重复传入 `--project ID` 指定范围，或用 `--no-projects` 仅聊天。`--request-id UUID` 可用于同一问题、范围和会话的重试。历史记录按时间正序返回最近 12 轮，用 `--before TURN` 向前翻页。远程页面会根据中继大小限制缩短。
- 解绑保留本机文件和历史记录，暂停相关计划。再次绑定生成新项目 ID。收窄目录范围后，不向模型发送超出当前范围的旧问答和关联运行摘要。
- 问答时所选模型会收到角色、记忆、已选技能的部分说明、最近至多 6 轮符合范围的问答、至多 5 次运行的状态和摘要、当前问题和可选的文件匹配行。模型可能在外部运行。聊天无执行工具，交给任务的内容以核对过的任务说明为准，仍使用 Bot 的角色、记忆及技能。
- Git 按 HEAD 搜索已提交文件。普通目录搜索当前磁盘上的常见文本和源码文件，每个目录最多检查 1500 个条目、读取 4 MiB，单文件上限 128 KiB。跳过符号链接、隐藏路径、常见依赖目录及敏感文件名。即时搜索按字面量匹配，每个目录最多发送 6 条，每条至多 320 个字符。智能搜索优先查找本地索引，索引命中每片至多 640 个字符。文件名过滤和脱敏无法识别所有敏感数据。

## 自托管与跨设备

长期运行可用 [Linux 一键部署脚本](bot-hosting.md) 设置常驻服务和资源配额。也可在 VPS 上用独立的低权限用户运行上述主机命令。主机和客户端登录同一个账户，使用相同的 API 地址。自建 API 时按[部署指南](deployment.md)配置 `KIPIVO_WEB_ORIGIN` 和 `KIPIVO_API_URL`。除本机回环地址外，中继要求 HTTPS。当前中继把在线连接保存在进程内，两端需要连到同一个 API 实例，反向代理要支持 SSE 并关闭响应缓冲。

VPS 没有浏览器时，用 `kipivo auth login --no-browser`，从输出的授权链接中读取 `redirect_uri` 的本地回调端口。在自己的电脑上用 `ssh -N -L 127.0.0.1:PORT:127.0.0.1:PORT user@vps` 转发该端口，再用本机浏览器打开授权链接。

```sh
# 分别在主机和客户端执行一次
kipivo host identity --label "My device" --json
```

通过可信渠道交换并核对两台机器的 `deviceId`、`publicKey` 和 `fingerprint`。私钥仅保存在各自状态目录的 `link-*.json` 中，权限为 `0600`。登录不会自动发布工作区。

```sh
# 主机上另开终端持续运行。PEER_ID 和 PEER_KEY 来自客户端
kipivo host publish --workspace "$W" --peer-id "$PEER_ID" --peer-pubkey "$PEER_KEY"
```

```sh
# 客户端。RELAY、HOST_ID 和 HOST_KEY 对应主机的 relayUrl、deviceId 和 publicKey
kipivo bot list --workspace "$W" \
  --host "$RELAY" --host-id "$HOST_ID" --host-pubkey "$HOST_KEY"
kipivo bot ask --workspace "$W" --bot "$B" --thread "$T" --message "继续上次的分析" \
  --host "$RELAY" --host-id "$HOST_ID" --host-pubkey "$HOST_KEY"
```

仅将工作区授权给可信设备。两端固定对方的公钥，用 Noise IK 建立加密会话。中继可见设备、时间、路由和密文大小。主机只需出站连接，保持本地 Core 套接字私有。

| 主机发布参数       | 客户端可以做什么                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------- |
| 默认               | 查看指定 Bot 的配置、记忆、历史和运行记录，提问并消耗主机模型额度。历史可能含此前引用的代码 |
| `--allow-source`   | 额外允许 `bot ask --search` 和 `--smart-search` 检索关联的 Git 与普通目录并发送匹配行给模型 |
| `--allow-run`      | 额外允许客户端指定任务文本并通过 `bot run --confirm` 发起执行。确认发生在客户端             |
| `--allow-approval` | 额外允许查看和单次处理整个工作区的审批，含其他任务。禁止整次 Run 的持续授权                 |

主机可用 `kipivo approval preview --workspace "$W" --approval "$A" --digest "$DIGEST"` 查看仍在等待审批的命令或文件改动。预览仅供本机使用。

远程命令均需附上上面的三个主机参数。审批前使用 `approval list --workspace "$W"` 核对操作和摘要，再使用 `approval respond --workspace "$W" --approval "$A" --decision deny --digest "$DIGEST"` 拒绝，或在确认后选择 `allow`。远端无法通过此入口修改记忆、配置密钥或直接调用主机终端。

每台主机同时发布一个工作区给一台设备，同一设备的命令依次运行。中继不缓存离线消息。停止 `host publish`、退出登录或在账户中撤销设备可关闭访问，已启动的 Run 需单独处理。会话过期需重新登录。中继或服务断开后重新启动发布命令。长期运行可用服务管理器分别托管 Core 和发布进程。

## 补看离线期间的任务变化

```sh
kipivo bot brief --bot "$B"
kipivo bot brief --bot "$B" --workspace "$W" --since "$LAST_SEEN_ISO" \
  --host "$RELAY" --host-id "$HOST_ID" --host-pubkey "$HOST_KEY"
```

默认查询最近 24 小时。远端沿用已配对设备和工作区权限。结果中有当前活跃数、需要关注的数量、时间范围内已结束数和最近变化。每页最多 50 条，翻页时沿用同一 `--since`，把返回的 `next` 作为 `--before`。全部查完后可用第一页的 `observedAt` 开始下一次查询，按运行 ID 和更新时间去重。只统计仍有关联权限的项目，不返回问题、回答或文件路径，不触发模型和任务。

## 迁移到另一台主机

```sh
kipivo workspace export --workspace "$W" --out /private/demo.json
# 在目标主机准备好 Git 仓库和同名模型配置，安全传输导出文件
kipivo workspace import --file /private/demo.json --remap /old/repo=/new/repo
```

导入时仅为明确重映射的项目恢复只读关联。检查计划保持暂停，需重新核对并启用。单工作区导出格式为 v6，不复制主动任务授权和知识索引。导出文件含明文对话、记忆、任务和工件，需要限制访问。导入时可以用 `--workspace-id` 复制为新工作区，Bot、会话和对应 Run 会一起重新关联。设备身份、登录凭据和模型密钥需要在新主机单独配置。
