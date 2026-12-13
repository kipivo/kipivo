# Bot 跨项目知识库

在「我的 Bot → 知识库」中，给需要检索的文件夹逐个建立索引。只读授权即可使用。勾选索引后输入关键词，结果会显示所属目录、相对路径、起始行和片段。这里的检索在本机完成，不调用模型。

聊天开启「智能搜索」后，Bot 会优先在当前对话选择的文件夹中找索引匹配。没有可用命中的目录会回退到即时搜索。找到的片段可能随问题交给当前模型。使用精确文本搜索时仍直接查找原文。聊天中的引用可以展开核对版本。

## 在主机上使用 CLI

用 `bot list` 查看 Bot 和项目 ID。下例用 `B` 表示 Bot，`P` 和 `Q` 表示两个已关联项目。重建也使用 `build`。

```sh
kipivo bot knowledge build --bot "$B" --project "$P" --confirm
kipivo bot knowledge build --bot "$B" --project "$Q" --confirm
kipivo bot knowledge watch --bot "$B" --project "$P" --confirm
kipivo bot knowledge list --bot "$B"
kipivo bot knowledge search --bot "$B" --project "$P" --project "$Q" --query "登录回调"
kipivo bot ask --bot "$B" --project "$P" --message "这个项目如何处理登录回调？" --smart-search
kipivo bot knowledge unwatch --bot "$B" --project "$P" --confirm
kipivo bot knowledge clear --bot "$B" --project "$P" --confirm
```

`knowledge search` 省略 `--project` 时查找当前 Bot 的全部关联目录。每个项目最多返回 6 项，跨项目轮流取结果，总计最多 32 项。可尝试完整类名、文件名或两个以上汉字的关键词。

## 检索模式

桌面「目录搜索」与命令行 `--mode` 提供三种模式。普通检索和聊天的智能搜索默认混合排序。

- `keyword` 使用 FTS5 哈希词，适合精确标识符，支持驼峰词和相邻汉字组合。
- `semantic` 在本机将词和内置中英文概念编码为稀疏向量，按余弦相似度排序。例如「登录」可召回含 `authenticate` 的片段。再从本项目最相关的少量片段提取共现词，补充相关结果。概念主要覆盖软件开发，不下载或调用神经网络模型。冷门领域、未收录的同义词或短文本可能没有语义命中。
- `hybrid` 合并语义与关键词排名。命中仍须通过文件和版本复核。

## 私人知识图谱

打开「知识图谱」，选择已建立索引的目录，沿节点查看关联。项目下展示经复核的文档和 Bot 任务，已确认的任务经验会自动关联原任务。任务节点只显示时间和 ID。选择文档或任务后，可在下方记录一条决策或经验。图谱按项目隔离，不会自动把笔记发给模型或协作者。

```sh
kipivo bot knowledge search --bot "$B" --project "$P" --mode semantic --query "登录"
kipivo bot knowledge graph --bot "$B" --project "$P"
kipivo bot knowledge note --bot "$B" --project "$P" --kind decision --text "先用只读模式验收" --confirm
kipivo bot knowledge note --bot "$B" --project "$P" --kind experience --text "更新前检查回调地址" \
  --task "$TASK_ID" --path "$DOC_PATH" --line "$LINE" --revision "$DOC_REV" --confirm
kipivo bot knowledge forget --bot "$B" --project "$P" --id "$NOTE_ID" --confirm
```

- `--task` 填图谱中的 `taskId`。`--path`、`--line`、`--revision` 一起填写，取自搜索结果或图谱的文档节点。来源过期时不再连接，原笔记保留并标记 `stale`。删除私人笔记使用 `noteId`。来源为已保存任务经验的条目，在记忆管理中维护。
- 每个项目最多 64 条私人笔记。图谱分别列出最多 64 份文档、64 个任务和 64 条任务经验，额外保留已关联的有效文档。笔记正文以本地文本保存，请勿写入敏感信息。清空索引、解除关联或替换目录后重建会删除私人笔记。已有任务经验遵循原记忆的生命周期。

## 按协作目标共享

同一账号内，[协作目标](bot-jobs.md)的负责 Bot 可在「共享索引」向执行步骤的另一个 Bot 发起邀请。选择项目及版本、目标和成员，确认后切换到成员 Bot 接受。可检索的是这个版本的已索引片段，不含绝对目录路径、聊天、任务、笔记、写入权或转授权。邀请会展示双方名称、目标标题、项目名称、版本和相关 ID。即使已接受，普通搜索、聊天和自动任务也不会读取共享内容。

```sh
kipivo bot knowledge list --bot "$B"
kipivo bot knowledge partners --bot "$B"
kipivo bot knowledge share --bot "$B" --project "$P" --revision "$INDEX_REV" \
  --job "$JOB_ID" --recipient "$MEMBER" --confirm
kipivo bot knowledge shares --bot "$MEMBER"
kipivo bot knowledge accept --bot "$MEMBER" --id "$SHARE_ID" --confirm
kipivo bot knowledge shared-search --bot "$MEMBER" --id "$SHARE_ID" --query "登录" --mode hybrid
kipivo bot knowledge revoke --bot "$B" --id "$SHARE_ID" --confirm
```

`INDEX_REV` 取自 `list` 的项目版本，普通目录的项目版本与单个文档的版本不同。双方均可用 `revoke` 拒绝、退出或撤回。目标须处于执行、阻塞或待验收状态。暂停或结束目标、移除成员、停用任一 Bot、清空或解绑、索引版本变化后，原授权失效。复核期间撤销也会拦截返回。已读取的内容无法收回，桌面共享列表每 15 秒刷新一次。只有在允许协作者检索该版本的全部已索引文件时才发出邀请。

## 自动更新

索引建立后，在文件夹旁选择「自动更新」并确认，或在主机执行 `watch`。每个文件夹单独开启，默认关闭。「停止自动更新」或 `unwatch` 保留已有索引。`list` 中的 `indexedAt` 是上次建索引的时间，`checkedAt` 是上次成功检查时间，`nextCheckAt` 是下次检查时间。

- 登录有效且 Core 运行时，每 5 分钟检查一次。调度器每轮最多检查 8 个到期目录，按到期顺序逐个处理。主机休眠或账号未登录时，更新会顺延，恢复后只检查当前版本。
- Git 先比对 HEAD。普通目录按下述限制重新读取文件。内容发生变化时，重用路径、起始行和文本未变的片段，仅更新对应版本。新文件、修改和删除都会反映在下一次成功更新中。
- 目录身份改变、检查失败或停用 Bot 会暂停自动更新，`pausedReason` 显示原因。目录被替换后，请先核对路径，再手动重建并重新开启。解绑或清除索引也会删除该目录的自动更新设置。

## 范围与限制

- Git 读取已提交的 HEAD。普通目录读取磁盘上的常见源码和文档。排除隐藏路径、敏感文件名、符号链接及不受支持的格式。过滤不能识别所有秘密，请只关联允许检索的目录。
- 每个项目扫描上限为 1,500 个条目、4 MiB、每个文件 128 KiB，最多保留 1,200 个片段，每片最多 640 个字符。出现「仅部分内容已索引」时，可缩小授权目录或使用精确搜索。
- 索引变更在一次事务内生效。命中时复核目录授权、文件版本和片段摘要。失效候选会被排除，`staleProjectIds` 标出需重建的项目。新增文件和新词要等索引更新后才会出现在结果里，没有过期提示也可能存在未收录的变化。
- 索引按登录用户、Bot 和项目隔离。索引表保存相对路径、行号、版本、片段摘要、分词哈希和稀疏向量，不保存源文件原文。哈希和向量仍可能泄露主题及可猜测的关键词，应保护本机数据库。清除索引和解绑均不删除源文件或已有对话。在线备份及工作区导出不携带可查询的知识索引、私人图谱笔记或共享授权。
