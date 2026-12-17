import type { Message, RunSummary } from "./types";

const reasons: Partial<Record<NonNullable<RunSummary["errorCode"]>, string>> = {
  CONTEXT_CHANGED: "记忆、附件或 Bot 配置已变更，已停止本轮。重新发送前请检查已执行的工具。",
  CONTEXT_OVERFLOW: "输入超出上下文窗口，请精简内容或更换模型。",
  INVALID_CREDENTIALS: "模型密钥不可用，请检查模型服务设置。",
  UNSUPPORTED_CAPABILITY: "当前模型不支持本次请求，请检查模型能力。",
  RATE_LIMITED: "模型服务已限流，请稍后重试。",
  PROVIDER_UNAVAILABLE: "模型服务暂时不可用，请检查连接或稍后重试。",
  PROVIDER_TIMEOUT: "模型响应超时，请先检查调用记录。",
  TOOL_DENIED: "工具调用未获授权，请检查执行记录。",
  STORAGE_UNAVAILABLE: "本地存储不可用，请检查后重试。",
  RUN_INTERRUPTED: "生成中断，请先检查执行记录。",
  RUN_CANCELLED: "已停止生成。",
};

export function outputLimitLabel(limit?: number) {
  if (limit === 0) return "已达模型服务输出上限";
  return limit ? `已达 ${limit} Token 输出上限` : "已达输出上限";
}

// The snapshot orders attempts oldest first. A subsequent answer supersedes
// earlier notices, but regenerating an older answer can itself still fail.
export function unresolvedAttempts(runs: RunSummary[], reply?: Message) {
  if (reply?.role !== "assistant") return runs;
  const answered = Date.parse(reply.createdAt);
  return runs.filter(
    (run) =>
      (run.previousRunId && run.previousRunId === reply.producingRunId) ||
      (run.createdAt && Date.parse(run.createdAt) > answered),
  );
}

export function RunFailure({
  run,
  count,
  limit,
  usage,
  busy,
  retry,
  openSettings,
}: {
  run: RunSummary;
  count: number;
  limit?: number;
  usage: string;
  busy: boolean;
  retry: () => void;
  openSettings?: () => void;
}) {
  const limited = run.errorCode === "OUTPUT_LIMIT" || limit !== undefined;
  const reason = limited
    ? outputLimitLabel(limit) +
      (limit === 0 ? "，可精简问题或更换模型。" : "，可精简问题或调整输出设置。")
    : ((run.errorCode && reasons[run.errorCode]) ??
      (run.status === "cancelled" ? "已停止生成。" : "本次生成未完成。"));
  const configure =
    limited ||
    run.errorCode === "INVALID_CREDENTIALS" ||
    run.errorCode === "UNSUPPORTED_CAPABILITY";
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line pt-2 text-xs text-secondary">
      <div className="min-w-0 flex-1 basis-44">
        <p>{reason}</p>
        {(count > 1 || usage) && (
          <p className="mt-0.5 text-[11px] tabular-nums">
            {count > 1 && `已尝试 ${count} 次`}
            {count > 1 && usage && " · 上次 "}
            {usage}
          </p>
        )}
      </div>
      <div className="ml-auto flex items-center gap-1">
        {configure && openSettings && (
          <button
            type="button"
            disabled={busy}
            className="rounded-lg px-2 py-1 hover:bg-hover hover:text-ink disabled:opacity-50"
            onClick={openSettings}
          >
            模型设置
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          className="rounded-lg px-2 py-1 font-medium text-accent hover:bg-hover disabled:opacity-50"
          onClick={retry}
        >
          重试
        </button>
      </div>
    </div>
  );
}
