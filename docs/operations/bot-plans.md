# 本机 Bot 检查计划

计划按时查看一个关联文件夹的 Kipivo 运行记录，把新增问题放进指定的 Bot 对话。可以给只读文件夹创建检查计划。Core 在本机读取 SQLite，生成报告时无需模型、Runner、云端中继或常驻聊天窗口。检查不会读取源码、执行命令、重跑测试或处理审批。

## 在桌面端开始

1. 登录，在「我的 Bot」中选择一个 Bot。首次使用时先[关联文件夹并建立对话](bot-host.md)。一个 Bot 可以有多个文件夹，每条计划只检查其中一个。
2. 打开「计划」，选择「新建计划」。核对文件夹和投递对话。需要跟随目标状态时可选同一工作区的活跃 Goal。
3. 选择每天、周一至周五或固定间隔。也可以输入「工作日下午三点半检查项目」「每隔两小时」或 `Every weekday at 09:00`。先核对识别出的周期和时区，点击「应用时间」。本机规则只能填写时间，保存前请确认时区和下次检查。周一至周五按当地星期计算，未使用节假日日历。
4. 按需开启系统通知，选择静默时段，点击「保存」。用「立即检查」试跑。「检查记录」会列出计划时间、实际时间和结果。检查到新增问题后，回到原对话查看项目报告，也可以在「计划」打开未读项。
5. 点击问题打开对应运行并核对差异或待审批操作。过期、拒绝或已解决的问题不再提供有效操作。选择「起草任务」会预填对话输入框，发送问题后可以从回答创建任务。检查项目、权限和内容，再确认执行。

## CLI

从源码运行时可将 `kipivo` 替换成 `node apps/cli/dist/index.js`。使用同一个本机状态根目录，先登录，再启动 Core。跨设备连接不开放计划管理。

```sh
kipivo bot list
# B 是 Bot ID，P 是它的 folders 中的项目 ID，T 是以下命令返回的 threadId
kipivo bot threads --bot "$B"
kipivo bot plans preview --daily 09:00 --timezone Asia/Shanghai
kipivo bot plans preview --describe "工作日下午三点半" --timezone Asia/Shanghai
kipivo bot plans create --bot "$B" --project "$P" --thread "$T" \
  --name "早间检查" --weekdays 09:00 --timezone Asia/Shanghai \
  --quiet 22:00-08:00 --notify on
kipivo bot plans list --bot "$B"
# PLAN 为创建结果中的 id
kipivo bot plans run --bot "$B" --plan "$PLAN"
kipivo bot plans history --bot "$B" --plan "$PLAN"
kipivo bot plans reports --bot "$B" --thread "$T" --unread
# R 是报告 id
kipivo bot plans read --bot "$B" --receipt "$R"
kipivo bot plans edit --bot "$B" --plan "$PLAN" --interval 3600 --notify off
kipivo bot plans pause --bot "$B" --plan "$PLAN"
kipivo bot plans resume --bot "$B" --plan "$PLAN"
```

- 桌面与 CLI 共用本地时间识别规则。`--describe` 支持每天、周一到周五、按分钟或小时重复的时间，例如 `weekdays at 3:30 pm` 或 `every 30 minutes`。`preview` 返回周期、时区和下次检查时间。预览不会创建计划。使用 `--describe` 创建或编辑时，核对后传入相同的描述与时区并加 `--confirm`，不可混用其他时间参数。无法识别时可手动设置。
- 只描述时段时，上午默认 09:00，中午 12:00，下午 15:00，晚上 20:00。提到「失败任务」等词只帮助识别时间，检查范围仍为指定项目的失败、检查异常和待审批项。不会执行描述中的命令或调用模型。
- 创建或编辑时用 `--daily HH:mm`、`--weekdays HH:mm` 或 `--interval 秒数` 选择一种周期。间隔为 60 秒至 31 天，桌面界面使用分钟。未指定时区时使用客户端系统时区。保存后的计划固定使用该时区，返回的 ISO 时间为 UTC。
- `--goal ID` 关联活跃目标，`--goal none` 清除关联。`--quiet off` 关闭静默。编辑可只传待修改字段，更改 `--project` 或 `--thread` 时另加 `--confirm`。
- `run --request-id UUID` 可安全重试，同一计划和请求 ID 返回同一份结果。`history` 与 `reports` 每页最多 50 条，`--before ID` 用上一页最后一条记录的 ID 继续读取。
- `kipivo bot plans delete --bot "$B" --plan "$PLAN" --confirm` 会永久删除该计划、检查记录和报告，原始运行与聊天记录保留。

## 时间、权限与恢复

- 默认每分钟扫描。休眠或离线跨过多次计划，恢复后只补最近一次。间隔沿原时间推进。每日计划遇到夏令时跳过不存在的当地时间，重复出现的时刻只执行第一次。暂停后恢复从当前时间重新计算。
- 计划时间与待处理记录一起提交。Core 重启后继续处理未完成记录。对话繁忙时延后投递，同一计划仍有未完成检查时记为 `overlap`。手动检查不会改变周期。解绑文件夹、投递对话失效或关联目标停用会暂停计划。恢复前请核对并按需修改目标。
- Core 离线时不工作。桌面端连接后提供本机登录有效期，CLI 使用同一状态目录下有效的本机登录。两者都失效后停止自动检查。Core 重启后需桌面重新连接或保有有效 CLI 登录。
- 每次检查只比较该项目最近 50 次运行中各任务最后一次的失败状态和最后一次检查结果，另查全部尚未到期的待审批。报告关联运行、检查和审批 ID。相同问题只提醒一次，状态更新后旧提示失效。`no_change` 表示没有新问题。
- 新建时默认关闭系统通知。启用后，桌面端完成登录并接入本机 Core 后，顶部未读入口会汇总各个 Bot 的报告。WebView 支持且已授权系统通知时，在工作台或另一个 Bot 对话中也能收到提醒。系统通知仅显示类别和数量。静默、五分钟前产生或已投递过系统通知的报告仍可在应用内查看。桌面端关闭时仍可通过 CLI 查询。
- 第 3 版工作区导出保留计划配置。导入时只为用户明确映射到本机的路径建立只读关联。计划一律暂停，不带入 Goal 授权、投递历史或通知。确认项目和对话后手动恢复。在线数据库备份也会暂停备份副本中的计划，保持源数据库的计划状态不变。

## 验证

在项目根目录执行 `pnpm build` 和 `pnpm --filter api exec tsc -p tsconfig.test.json` 后，可以运行以下测试。调度测试使用可控时钟和临时 SQLite，集成测试使用隔离目录及本机 UDS，无需模型密钥。

```sh
node --test packages/daemon/dist/bot/bot-plans.test.js packages/storage/dist/backup-export.test.js
node --test apps/desktop/tests/bot-plan-template.test.mjs
node --test --test-name-pattern='bot plans use' tests/integration/bot.test.mjs
```
