import { Copy, Check, Globe, RotateCcw, Pencil, Undo2 } from "@kipivo/ui/icons";
import type { ConversationController } from "./useConversation";
import type { Message } from "./types";
import type { ToolSource } from "./tool-timeline";

export function AnswerActions({
  chat,
  msg,
  body,
  sources,
  usage,
  retry,
}: {
  chat: Pick<
    ConversationController,
    "busy" | "activeRunId" | "copiedId" | "handleCopy" | "setEditing" | "handleClearLocalEdit"
  >;
  msg: Message;
  body: string;
  sources: ToolSource[];
  usage: string;
  retry: () => void;
}) {
  const { busy, activeRunId, copiedId, handleCopy, setEditing, handleClearLocalEdit } = chat;
  return (
    <>
      <button title="复制" aria-label="复制" onClick={() => void handleCopy(msg.id, body)}>
        {copiedId === msg.id ? <Check size={15} /> : <Copy size={15} />}
      </button>
      {sources.length > 0 && (
        <details className="relative">
          <summary className="cursor-pointer list-none p-1.5" title="来源" aria-label="来源">
            <Globe size={15} />
          </summary>
          <div className="absolute bottom-full left-0 z-10 max-h-48 w-60 overflow-auto rounded-xl border border-line bg-surface p-2 shadow-lg">
            {sources.map((s, i) => (
              <a
                key={i}
                className="block truncate p-1 text-accent"
                href={s.url}
                target="_blank"
                rel="noopener noreferrer"
                title={s.url}
              >
                {s.title}
              </a>
            ))}
          </div>
        </details>
      )}
      <button
        disabled={busy}
        title="本地编辑"
        aria-label="本地编辑"
        onClick={() => setEditing({ messageId: msg.id, mode: "answer", text: body })}
      >
        <Pencil size={15} />
      </button>
      <button
        disabled={busy || !!activeRunId}
        title="换模型再问"
        aria-label="重试生成"
        onClick={() => retry()}
      >
        <RotateCcw size={15} />
      </button>
      {msg.localEdit && (
        <button
          disabled={busy}
          title="恢复原文"
          aria-label="恢复原文"
          onClick={() => void handleClearLocalEdit(msg.id)}
        >
          <Undo2 size={15} />
        </button>
      )}
      {usage && <span>{usage}</span>}
    </>
  );
}
