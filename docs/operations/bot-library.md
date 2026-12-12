# 管理 Bot、对话和长期记忆

登录桌面端后打开「我的 Bot」。可以从空白配置或日常助手、代码审查、写作搭档、资料研究四个模板开始。模板只填写名称、头像和指令，创建时可修改。创建后可直接对话，查看项目文件或执行任务时，再按需[关联目录](bot-host.md)。

## 复制、停用和删除

在「编辑 Bot」中管理当前 Bot。

- **复制 Bot** 会复制头像、角色指令、模型配置名称、已选技能和执行环境。新 Bot 使用自己的工作区。它没有原 Bot 的目录关联、权限、聊天记录、记忆和计划。使用远程执行环境前仍需核对目标目录和主机。
- **停用** 需要确认。系统保留数据，暂停该 Bot 的检查计划及相关自主任务。重新启用后，需单独恢复计划或任务。
- **删除** 需要确认。系统删除该 Bot 的私有工作区及其数据库记录，不会操作已关联目录中的用户文件。此操作不能撤销。请先导出需要的内容。已有备份、导出文件和浏览器资料需分别管理。
- 正在生成回答、等待审批、执行任务或检查时，先等待完成或取消运行，再停用或删除。

## 对话

侧栏可按标题、提问和回答搜索当前 Bot 的对话。「管理」可重命名、置顶或归档。归档会暂停关联的检查计划和自主任务，保留历史记录。在「已归档」里可以搜索和恢复对话。恢复对话不会自动恢复执行。

桌面端按账号、Bot 和对话分别保存未发送的草稿及目录选择。草稿保存在当前设备的本地浏览器存储里，发送成功后清除。清除本地存储也会移除草稿。草稿不进入工作区导出文件。

「智能检索」只对当次问题生效。勾选后，系统会在所选目录中搜索相关内容并将匹配片段发给模型。也可以直接输入精确文本。点击回答中的引用可查看来源上下文。

## 长期记忆

「记忆」顶部的偏好适用于该 Bot 的所有对话。下方的「长期记忆」支持逐条添加、编辑、删除，并指定对所有对话或单个目录生效。目录记忆只在当前授权仍有效且对应目录被选中时参与上下文。解除关联后，已有记忆仍可查看和删除，重新关联同一路径不会重新使用旧目录身份。

系统从最近 100 条尚未处理的用户提问中识别明确的偏好表达，如「请记住：文档用简体中文」。建议只来自未归档对话中的用户文字。未选择目录时建议适用于所有对话，选择一个目录时仅适用于该目录，选择多个目录时不自动提出建议。只有点击「接受」后，建议才成为长期记忆。点击「忽略」后，同一条提问不会再次建议。提问本身仍会发给所选模型，请勿填写密码或密钥。

### 偏好冲突与来源

每条记忆最多 512 个字符。可填写「偏好键」，或直接使用 `包管理器：pnpm`、`language=English` 的格式。系统会统一键的全半角、大小写和空格。普通句子可以不设键。对于同一 Bot 的同一范围，完全相同的内容只保存一次。更改同键偏好须先核对旧值、新值和范围，再确认替换。若其间记忆发生变化，需要重新核对。

可用键或正文搜索，并按目录或来源筛选。来自对话的记忆可查看原始提问。编辑这类记忆会保留来源和原范围，解除目录关联后不再显示原始提问。每次修改都会更新版本号。

### 预览模型上下文

在「预览模型上下文」里输入测试问题，按「查看入选记忆」即可本地检查哪些长期记忆会随问题发送。该操作不调用模型。预览使用上方目录范围和测试问题，忽略列表的文字搜索和来源过滤。「全部范围」会考虑全部关联目录，「所有对话」只考虑全局记忆。

系统先核验目录权限。所选目录的同键偏好会排除本次请求中的同键全局偏好。选择多个目录时，目录偏好分别带有目录名和 ID。系统先选目录记忆，再选全局记忆。同一层按与提问匹配的词语和汉字组合排序，键匹配权重更高，得分相同的优先选最近更新的记忆。每次最多选 16 条，含目录标签和 JSON 格式在内共计不超过 4,096 个字符。超出剩余长度的条目会被跳过。

## 主机 CLI

以下示例中的 `B`、`T`、`P` 分别为 Bot、会话和已关联目录的 ID。管理操作在主机本地执行。

```sh
kipivo bot templates --language zh
kipivo bot create --template reviewer --language zh --name "代码审查"
kipivo bot copy --bot "$B" --name "审查副本"
kipivo bot threads --bot "$B" --search "文档"
kipivo bot thread --bot "$B" --thread "$T" --title "文档规范" --pin
kipivo bot thread --bot "$B" --thread "$T" --archive
kipivo bot threads --bot "$B" --archived
kipivo bot thread --bot "$B" --thread "$T" --restore --unpin
kipivo bot ask --bot "$B" --project "$P" --message "入口在哪里？" --smart-search
kipivo bot memory list --bot "$B"
kipivo bot memory save --bot "$B" --project "$P" --key 包管理器 --text "本项目使用 pnpm"
kipivo bot memory list --bot "$B" --project "$P" --source manual --search 包管理器
kipivo bot memory preview --bot "$B" --project "$P" --search "本项目的包管理器是什么？"
```

在 `memory list` 的 `suggestions` 中找到 `turnId` 并赋给 `TURN`。选择 `accept` 或 `reject` 其中一项。编辑已有记忆时使用 `memories` 中的 `id`，并显式传入 `--project` 或 `--global`。使用 `memory source` 可查看对话来源。替换同键偏好时，在 `save` 或 `accept` 命令中使用 `--replace` 指定当前条目的 `id`，传入刚核对的 `version`，并加上 `--confirm`。`preview` 支持重复指定 `--project`，默认仅预览全局记忆。

```sh
kipivo bot memory accept --bot "$B" --turn "$TURN"
kipivo bot memory reject --bot "$B" --turn "$TURN"
kipivo bot memory source --bot "$B" --id "$MEMO"
kipivo bot memory save --bot "$B" --project "$P" --key 包管理器 --text "本项目使用 npm" \
  --replace "$MEMO" --version "$VERSION" --confirm
kipivo bot memory delete --bot "$B" --id "$MEMO"
```

停用使用 `kipivo bot disable --bot "$B" --confirm`，重新启用使用 `kipivo bot enable --bot "$B"`。只有确认不再需要该 Bot 的工作区时，才运行 `kipivo bot delete --bot "$B" --confirm`。

工作区导出格式 v5 保留会话标题、置顶和归档状态、长期记忆及其版本和来源、建议决定及 Bot 停用状态。导入时会重新映射标识，只有显式映射到本机的目录才获得只读权限。导出文件包含对话与记忆原文，请妥善保管。
