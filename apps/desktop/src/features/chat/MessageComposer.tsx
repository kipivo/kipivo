import type { ChangeEvent, ReactNode } from "react";
import type { Attachment } from "../../mygo.gen";

interface MessageComposerProps {
  controls?: ReactNode;
  draft: string;
  busy: boolean;
  activeRunId: string | null;
  attachments: Attachment[];
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onAttachFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onDeleteAttachment: (attachmentId: string) => void;
}

export function MessageComposer({
  controls,
  draft,
  busy,
  activeRunId,
  attachments,
  onDraftChange,
  onSend,
  onCancel,
  onAttachFile,
  onDeleteAttachment,
}: MessageComposerProps) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <label className="cursor-pointer rounded-lg border border-line px-2 py-0.5 text-[11px] text-secondary hover:text-ink">
          ＋ 附件
          <input
            type="file"
            accept=".txt,.md,.json,.csv,.ts,.tsx,.go,.py,.js"
            disabled={busy}
            onChange={onAttachFile}
            className="hidden"
          />
        </label>
        {attachments.map((att) => (
          <span
            key={att.id}
            className="inline-flex items-center gap-1 rounded-lg border border-line bg-hover px-2 py-0.5 text-[11px] text-ink"
          >
            <span className="max-w-32 truncate">{att.name}</span>
            <button
              type="button"
              disabled={busy}
              aria-label={`移除附件 ${att.name}`}
              onClick={() => onDeleteAttachment(att.id)}
              className="text-secondary hover:text-ink"
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="flex items-end gap-2 pt-1">
        <textarea
          rows={2}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !busy &&
              !activeRunId
            ) {
              event.preventDefault();
              onSend();
            }
          }}
          placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
          aria-label="消息输入框"
          className="min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-sm leading-6 text-ink outline-none"
        />
        {activeRunId ? (
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="shrink-0 rounded-xl border border-line bg-hover px-3 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
          >
            停止
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || draft.trim().length === 0}
            onClick={onSend}
            className="shrink-0 rounded-xl bg-ink px-3 py-2 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
          >
            发送
          </button>
        )}
      </div>
      {controls}
    </>
  );
}
