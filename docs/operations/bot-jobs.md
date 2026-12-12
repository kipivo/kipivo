# 本机多 Bot 协作目标

协作目标有一个负责 Bot、一组完成条件和最多 24 个步骤。在「我的 Bot」选中负责人，进入「目标」。从对话中创建目标会记录对话 ID。步骤在各自的 Bot 工作区执行，负责人工作区保存目标、依赖、阶段记录和验收说明。原始对话和运行证据留在接收方。

## 桌面流程

1. 填写目标和可判断的完成条件，可选复查时间。到期后阶段汇报会标出「已到复查时间」。该提示不会新增模型调用。
2. 只需本地拆解时，每行填写一条指令，按「拆解为步骤」生成本机草稿。勾选「按顺序执行」将形成串行依赖。可以逐步修改、删除、追加步骤，指定负责人、执行方式和等待条件。
   也可留空分行输入，选择「请负责人拟定步骤」。确认后将目标和完成条件发送至负责人的模型一次，创建无项目关联的新对话。模型只能提供步骤说明和前序依赖，建议默认由负责人只读审查。请核对并手动指定要执行的步骤和文件夹。
3. 选择「执行任务」需要接收方已有的本机可写文件夹，执行环境支持本地与本地容器。选择「只读审查」时，请把愿意交给审查方的材料直接写在该步骤中。依赖只传递是否已完成，不会自动转交文件、运行输出或其他对话。
4. 点击「保存并核对」。检查所有 Bot、文件夹、环境、模型、服务地址与说明。启动后每个符合条件的步骤都会调用其接收方模型，可能产生费用。一个目标最多并行 4 个 Bot，同一个 Bot 串行调度，整台主机的目标队列最多同时占用 4 个 Bot。
5. 确认启动后，在「阶段汇报」看状态。进入接收方对话查看证据和处理审批。所有任务仍经过本机 Core 的 PolicyEngine 和单次摘要审批。工作流不会代用户批准操作、重跑测试、合并代码或请求远端 SSH 沙箱。
6. 只读审查使用新的空白对话，不挂载任何项目，不提供执行工具。它会使用审查方自己的角色、技能及偏好。阅读结果并填写验收说明，点击「人工验收此步」后才可继续。运行成功、检查结果、合并和目标完成分别记录。所有步骤达成后，核对完成条件，写明证据并确认目标完成。

## 本机 CLI

先运行 `kipivo auth login`，使用和本机 Core 相同的 `--state-dir`。执行 `kipivo bot list` 取得 Bot 及其 `folders` 中的项目 ID。目标管理仅通过本机连接开放。将示例中的 ID 替换成当前账户的对应值，再把以下内容保存为 `goal.json`。

```json
{
  "title": "核对项目文档",
  "doneWhen": "两个目录的文档都已核对，审查意见已经阅读并逐项确认",
  "parallelism": 2,
  "steps": [
    {
      "id": "api",
      "kind": "run",
      "botId": "BOT_A",
      "projectId": "PROJECT_A",
      "prompt": "核对 API 示例，列出可能过期的说明",
      "dependsOn": []
    },
    {
      "id": "guide",
      "kind": "run",
      "botId": "BOT_B",
      "projectId": "PROJECT_B",
      "prompt": "核对安装文档中的运行环境要求",
      "dependsOn": []
    },
    {
      "id": "review",
      "kind": "review",
      "botId": "BOT_C",
      "prompt": "审查我提供的发布要求，指出还需补充的核验项。要求是 API 示例有效且安装环境说明准确。",
      "dependsOn": ["api", "guide"]
    }
  ]
}
```

步骤 ID 使用字母、数字、连字符或下划线。依赖不能重复、成环或引用未定义步骤。`reviewAt` 可填写带时区的 ISO 时间。`--thread` 指定负责人工作区内关联的对话。保存草稿不会派发执行。

```sh
# OWNER 为负责 Bot 的 ID。可选 suggest 只生成建议，不创建或启动任务。
kipivo bot jobs suggest --bot "$OWNER" --model "$PROFILE" --title "核对文档" \
  --done-when "示例可运行" --confirm
kipivo bot jobs create --bot "$OWNER" --file goal.json
kipivo bot jobs list --bot "$OWNER"
# JOB 为创建结果中的 id
kipivo bot jobs show --bot "$OWNER" --job "$JOB"
# 读完所有步骤后，将 DIGEST 设为刚查看的 digest
kipivo bot jobs start --bot "$OWNER" --job "$JOB" --confirm "$DIGEST"
kipivo bot jobs evidence --bot "$OWNER" --job "$JOB" --step review
```

每次状态变化都更新版本和确认摘要。确认命令必须用 `show` 重新查看的当前 `digest`。请勿将自动读取摘要并确认的脚本当成人工核对。`show` 和 `evidence` 会显示指令或审查内容，请在私密终端中查看。

```sh
kipivo bot jobs show --bot "$OWNER" --job "$JOB"
kipivo bot jobs accept --bot "$OWNER" --job "$JOB" --step review \
  --note "已核对审查意见和两份运行记录" --confirm "$DIGEST"
# 待验收时，再查看最新摘要并填写完成证据
kipivo bot jobs show --bot "$OWNER" --job "$JOB"
kipivo bot jobs complete --bot "$OWNER" --job "$JOB" \
  --note "安装和 API 示例均已核验" --confirm "$DIGEST"
```

## 暂停、取消与恢复

- `pause` 停止派发后续步骤，已经开始的运行仍可继续。`resume --confirm "$DIGEST"` 重新核验已授权目标后继续。配置、记忆、模型或授权变化导致无法启动时，使用 `refresh` 更新预览，再次检查并确认。归档关联对话或停用参与 Bot 会暂停相关队列。
- `cancel --confirm "$DIGEST"` 取消目标及待派发步骤，并通过 Core 请求取消已关联的运行。已发生的写入和已经送出的模型请求无法撤回。若正等待只读审查，接收方可能仍收到返回内容，队列不会继续。
- 失败会阻塞新派发。`retry --step ID --confirm "$DIGEST"` 仅能重新发起未被标为不可重放的失败步骤，每步最多 3 次额外尝试。已发生审批、工具副作用、检查失败、启动结果未知或中断的运行不会自动重放。先在接收方核实实际结果，必要时另建修复任务。只有核实完成后才使用带说明的 `accept`。仍处于未知运行状态的任务无法直接验收。
- 队列先在 SQLite 持久化派发记录，重启后按请求、会话和运行 ID 恢复。无法判明是否启动的步骤进入「结果未知」。Core 离线或登录失效时不会派发新步骤。运行及审批事件会唤醒队列，定期扫描负责漏掉的事件和到期复查。
- 在线备份会暂停副本中的协作目标。单个工作区导出不携带跨 Bot 队列、确认或依赖关系，以免把其他工作区的权限带到另一台主机。

## 验证

在项目根目录构建后运行以下测试。集成用例使用独立本机账户目录和模拟模型服务，检验审查输入隔离、确认摘要和最终验收。

```sh
pnpm --filter api exec tsc -p tsconfig.test.json
node --test packages/daemon/dist/bot-jobs.test.js apps/desktop/tests/bot-job-draft.test.mjs
cargo build --bin kipivod
node --test --test-name-pattern='bot jobs require|delegated jobs use' tests/integration/bot.test.mjs
```
