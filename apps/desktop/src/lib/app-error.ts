import { devCredentialHint, sqliteDev } from "./dev-storage";

const errorMessages: Record<string, string> = {
  "storage.not_initialized": "本地工作区尚未就绪，请稍后重试。",
  "chat.conversation_not_found": "该对话不存在或已被删除。",
  "chat.stale_selection": "会话版本已更新，请检查后重试。",
  "chat.run_busy": "本对话正在生成，请等待完成。",
  "chat.request_conflict": "请求状态冲突，请刷新后重试。",
  "chat.empty_message": "消息内容不能为空。",
  "context.source_removed": "引用的记忆、附件或 Bot 配置已变更，请重新检查。",
  "task.source_changed": "原计划、Bot、模型或已保存的结果已变更，请回到原问题检查。",
  "task.plan_lineage": "请先回到最新一次执行所在的分支。要使用旧计划，请在执行记录中恢复为新版本。",
  "task.return_to_branch": "请先回到原问题，再预览续跑。",
  "task.preview_changed": "执行记录或确认项已变更，请返回并重新预览。",
  "task.unavailable": "当前无法读取任务，请检查本地工作区。",
  "task.creation_disabled": "此工作区已暂停创建计划任务。",
  "task.resume_disabled": "此工作区已暂停续跑，仍可查看之前的结果。",
  "work.token_limit": "任务剩余预算不足。已保存的结果仍可查看。",
  "task.duplicate_memory": "这条记忆已存在。",
  "task.memory_unavailable": "记忆已变更，请重新选择。",
  "task.version_missing": "这个版本的计划已不可用。",
  "context.overflow": "消息超出当前模型上下文限制，请精简内容或切换更大上下文模型。",
  "provider.not_configured": "所选模型服务尚未配置或已被移除。",
  "provider.invalid_credentials": "模型服务密钥无效，请在设置中检查。",
  "provider.endpoint_key_required": "服务地址已更改，请为新地址重新输入 API Key。",
  "provider.old_key_cleanup_failed": "新地址已保存，但旧密钥未能删除。请检查本机凭据存储。",
  "provider.credential_reentry_required": "旧版密钥需要更新，请在模型设置中重新输入 API Key。",
  "provider.credential_recovery_failed": "无法更新旧凭据的恢复记录，请检查本地凭据目录权限。",
  "provider.credential_read_failed": "无法读取模型服务密钥，请检查本机凭据存储后重试。",
  "provider.keychain_locked": "系统钥匙串已锁定，请解锁后重试。",
  "provider.keychain_not_ready": "系统密钥服务尚未就绪，请稍后重试。",
  "provider.keychain_open_failed": "无法访问系统密钥服务，请确认服务已启动并解锁。",
  "provider.keychain_read_failed": "无法读取密钥，请检查系统密钥服务的访问权限。",
  "provider.authentication_failed": "认证失败，请检查密钥",
  "provider.missing_credentials": "模型服务缺少密钥，请在设置中补充。",
  "bot.invalid_address":
    "请将接收方和任务用空格分开。最多选择 4 个不同接收方、1 个独立引用来源，任务限 4000 字。",
  "bot.ambiguous_bot": "有多个同名 Bot，请从 @ 列表中选择。",
  "bot.unknown_recipient": "找不到接收方。请从 @ 列表选择另一个 Bot，或粘贴完整会话 ID。",
  "bot.invalid_session": "找不到会话，请使用当前账号下其他会话的完整 ID。",
  "bot.session_busy": "目标或引用会话正在生成，结束后再发送。",
  "bot.empty_reference": "引用会话还没有可用的已完成消息。",
  "bot.invalid_specialty": "协作专长限单行，最多 160 个字符。",
  "bot.invalid_partner": "请选择当前账号下的另一个 Bot。",
  "bot.delegation_unavailable": "协作关系或接收方已变更，请重新发起。",
  "search.settings_changed": "首选搜索源已变化，请保存后重试。",
  "search.no_results": "搜索源未返回有效结果，请尝试其他搜索源。",
  "search.key_unavailable": "搜索源密钥不可用，请重新配置。",
  "tools.disallowed_destination": "搜索地址指向非公网地址，连接已拦截。请更换搜索源或检查网络。",
  "tools.destination_unresolvable": "无法解析搜索地址，请检查网络或更换搜索源。",
  "tools.search_offline": "无法连接搜索源，请检查网络或更换搜索源。",
  "tools.search_read_failed": "搜索源返回了无法识别的内容，请更换搜索源。",
  "tools.timeout": "搜索超时，请重试或更换搜索源。",
  "search.invalid_settings": "请选择不同的首选和备用搜索源。",
  "search.invalid_searx": "请填写公开的 SearXNG HTTPS 地址，不含账号、参数或片段。",
  "search.invalid_key": "请检查 API Key 格式。",
  "search.key_required": "请填写所选搜索源的 API Key。",
  "search.key_write_failed": "无法保存搜索密钥，请检查本机凭据存储。",
  "search.key_cleanup_failed": "设置已保存，但旧密钥未能删除，请检查本机凭据存储。",
  "search.settings_unavailable": "无法访问搜索设置，请重新打开当前工作区。",
  "provider.tools_check_failed": "当前模型未能完成工具调用。请重试或切换模型。",
  "provider.tools_check_stale": "检测期间模型设置已改变，请重新检测。",
  "provider.tools_unsupported": "当前模型不支持工具调用。",
  "plugin.invalid_name":
    "名称需以字母或数字开头，只能包含英文字母、数字、点、横线和下划线，最多 64 个字符。",
  "plugin.invalid_input": "请选择不超过 128 KiB 的 UTF-8 编码 .ts 或 .js 文件。",
  "plugin.invalid_tool": "工具名称或描述无效，请检查名称是否重复或含有特殊字符。",
  "plugin.invalid_schema": "参数需要使用支持的 JSON Schema 对象，不能包含外部引用或正则表达式。",
  "plugin.conflict": "插件版本或启用状态已变化，请重新检查后再操作。",
  "plugin.unavailable": "该插件已停用、版本已变更或参数无效。",
  "plugin.runtime_failed": "插件未能运行，请检查默认导出、工具注册、依赖和运行时限制。",
  "plugin.worker_unavailable": "无法启动本地 Pi 运行环境。",
  "skill.prompt_size": "模板展开后为空或过长，请检查参数或缩短输入。",
  "skill.invalid_package":
    "请检查技能或模板的名称、正文和附件格式。名称仅支持小写英文字母、数字和连字符。",
  "skill.unavailable": "该 Bot 未启用此技能，请在技能设置中检查。",
  "skill.conflict": "技能已更新或移除，请重新打开技能设置。",
  "skill.ambiguous": "匹配了多个技能，请输入 / 选择一个。",
  "daemon.unavailable": "后台服务连接失败，请重新启动 Kipivo。",
  "pi.runtime_failed": "Pi 运行失败，请重试。",
  "run.max_tool_steps": "工具调用次数达到上限，未能生成最终回答。",
  "attachment.invalid_name": "附件文件名无效。",
  "attachment.invalid_size": "仅支持 256 KB 以内的非空文本附件。",
  "attachment.not_found": "附件不存在或已被移除。",
  "schedule.invalid_input": "请检查定时任务的名称、时间和内容。",
  "schedule.tools_required": "当前模型无法调用工具，请检查联网设置或切换模型后重试。",
  "schedule.changed": "草稿、对话或定时任务已变更，请重新预览。",
  "schedule.request_conflict": "请求与已有记录冲突，请核对定时任务。",
  "schedule.unknown": "暂时没有收到回执。请在定时任务中核对状态，避免重复创建。",
  "schedule.review_expired": "预览已过期，请重新检查执行时间。",
  "schedule.config_changed": "模型或 Bot 配置已变更，请重新预览。",
  "schedule.grant_required": "请先给该 Bot 授予定时联网搜索权限。",
  "schedule.busy": "本次执行尚未结束，请先停止执行。",
  "schedule.retry_unavailable": "这条记录已重试或不支持重试。",
  "schedule.translation_unavailable": "模型无法识别这份草稿，请手动填写。",
  "schedule.invalid_timezone": "时区名称无效，请使用标准 IANA 时区（如 Asia/Shanghai 或 UTC）。",
  "schedule.not_found": "定时任务不存在或已被删除。",
  "bot.not_found": "所选智能体不存在或已被删除。",
  "bot.invalid_name": "名称不能为空且不能超过 80 个字符。",
};

function rawErrorMessage(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message.trim();
  }
  return "";
}

/**
 * Maps Go apperr display keys (e.g. "UNSUPPORTED_CAPABILITY: schedule.invalid_timezone")
 * to user-facing localized copy while falling back cleanly for unknown failures.
 */
export function formatAppError(error: unknown, fallback: string): string {
  const raw = rawErrorMessage(error);
  if (!raw) return fallback;
  if (sqliteDev && raw.includes("provider.dev_credentials_unavailable")) return devCredentialHint;
  for (const [key, copy] of Object.entries(errorMessages)) {
    if (raw.includes(key)) return copy;
  }
  return fallback;
}
