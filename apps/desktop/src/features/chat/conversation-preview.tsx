import { AtSign, Hash, MessageSquareText, X } from "@kipivo/ui/icons";
import {
  modelIntentTask,
  suggestConversationMode,
  type ConversationAddress,
  type ConversationMode,
} from "./conversation-address";
import { useConversationIntent } from "./useConversationIntent";
import type { useConversationPreview } from "./useConversationPreview";

export function ConversationPreviewCard({
  address,
  current,
  model,
  result,
  choose,
  disabled,
}: {
  address: ConversationAddress;
  current: string;
  model?: { providerId: string; modelId: string };
  result: ReturnType<typeof useConversationPreview>;
  choose: (mode: ConversationMode | null) => void;
  disabled: boolean;
}) {
  const { preview, error, retry } = result;
  const task =
    !disabled && model && preview?.excerpt && !preview.busy ? modelIntentTask(address) : null;
  const intent = useConversationIntent(current, address.id, model, task);
  // A model's explicit "ask" is a decision. Don't replace it with a keyword
  // match or flash a competing suggestion during the debounce.
  const local =
    !address.mode && (!task || intent.failed) ? suggestConversationMode(address.task) : null;
  const suggestion = intent.mode ?? local;
  const warning = error || (preview?.busy ? "会话正在生成，结束后可重新检查。" : "");
  return (
    <section
      aria-label="会话预览"
      className="mt-2 space-y-2 rounded-xl border border-line bg-canvas px-3 py-2 text-xs text-secondary"
    >
      <div className="flex items-center gap-2">
        <MessageSquareText size={14} className="shrink-0 text-accent" />
        <strong className="truncate font-medium text-ink">
          {preview ? preview.title || "未命名会话" : "会话预览"}
        </strong>
        {preview && <span className="max-w-[38%] truncate">{preview.botName}</span>}
        <button
          type="button"
          className="ml-auto shrink-0 rounded p-1 hover:bg-hover"
          aria-label="移除会话 ID"
          disabled={disabled}
          onClick={() => choose(null)}
        >
          <X size={14} />
        </button>
      </div>
      {preview && (
        <p className="line-clamp-2 wrap-anywhere">
          {preview.excerpt || "会话还没有可引用的消息。"}
        </p>
      )}
      {warning ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="alert">{warning}</span>
          {retry && (
            <button type="button" className="text-accent" onClick={retry}>
              重新检查
            </button>
          )}
        </div>
      ) : !preview ? (
        <output>正在读取本地会话…</output>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {(["@", "#"] as const).map((mode) => {
            const send = mode === "@";
            const unavailable = !send && (!preview.excerpt || address.hasOtherQuote);
            return (
              <button
                type="button"
                key={mode}
                aria-pressed={address.mode === mode}
                aria-label={send ? "发送到此会话" : "引用此会话"}
                disabled={disabled || unavailable}
                title={unavailable && address.hasOtherQuote ? "每次只能引用一个会话" : undefined}
                className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1.5 hover:bg-hover aria-pressed:border-accent aria-pressed:text-accent disabled:opacity-50"
                onClick={() => choose(mode)}
              >
                {send ? <AtSign size={13} /> : <Hash size={13} />}
                {send ? "发送到此会话" : "引用此会话"}
                {suggestion === mode && !unavailable && (
                  <span className="text-accent">{local ? "本地建议" : "模型建议"}</span>
                )}
              </button>
            );
          })}
          <span aria-live="polite">
            {address.mode === "#"
              ? "只读引用，原会话不变"
              : address.mode === "@"
                ? "沿用目标会话的上下文"
                : intent.pending
                  ? "正用当前模型判断（仅发送任务文字）"
                  : intent.failed && !local
                    ? "模型暂不可用，请手动选择"
                    : "请选择发送或引用"}
          </span>
        </div>
      )}
    </section>
  );
}
