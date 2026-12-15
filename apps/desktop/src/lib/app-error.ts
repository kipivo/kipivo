const errorMessages: Record<string, string> = {
  "storage.not_initialized": "本地工作区尚未就绪，请稍后重试。",
  "chat.conversation_not_found": "该对话不存在或已被删除。",
  "chat.stale_selection": "会话版本已更新，请检查后重试。",
  "chat.run_busy": "本对话正在生成，请等待完成。",
  "chat.request_conflict": "请求状态冲突，请刷新后重试。",
  "chat.empty_message": "消息内容不能为空。",
  "context.overflow": "消息超出当前模型上下文限制，请精简内容或切换更大上下文模型。",
  "provider.not_configured": "所选模型服务尚未配置或已被移除。",
  "provider.invalid_credentials": "模型服务密钥无效，请在设置中检查。",
  "provider.missing_credentials": "模型服务缺少密钥，请在设置中补充。",
  "provider.tools_unsupported": "当前模型不支持工具调用。",
  "run.max_tool_steps": "工具调用次数达到上限，未能生成最终回答。",
  "attachment.invalid_name": "附件文件名无效。",
  "attachment.invalid_size": "仅支持 256 KB 以内的非空文本附件。",
  "attachment.not_found": "附件不存在或已被移除。",
  "schedule.invalid_input": "请填写完整的任务名称、Cron 表达式和提示词。",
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
  for (const [key, copy] of Object.entries(errorMessages)) {
    if (raw.includes(key)) return copy;
  }
  return fallback;
}
