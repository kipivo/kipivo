import { useState } from "react";
import { uiButton } from "@kipivo/ui";
import { Pin } from "@kipivo/ui/icons";
import { toast } from "@kipivo/ui/toast";
import { formatAppError } from "../../lib/app-error";
import type { MemoryCandidate } from "../../mygo.gen";
import { taskClient } from "../tasks/bridge";

export function MemoryProposal({
  conversationId,
  revision,
  note,
  botName,
  disabled,
  reviewed,
}: {
  conversationId: string;
  revision: number;
  note: MemoryCandidate;
  botName: string;
  disabled: boolean;
  reviewed: (accept: boolean) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function review(accept: boolean) {
    setPending(true);
    setError("");
    try {
      await taskClient.invoke("memory.review", {
        conversationId,
        revision,
        candidate: note,
        accept,
      });
      reviewed(accept);
      toast.success(accept ? "已记入长期记忆" : "已忽略这条建议");
    } catch (cause) {
      setError(formatAppError(cause, "未能确认记忆，请重新打开对话检查。"));
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      aria-label="记忆建议"
      className="mt-2 space-y-2 rounded-xl border border-line bg-surface px-4 py-3"
    >
      <div className="flex items-center gap-2 text-xs font-medium text-ink">
        <Pin size={14} className="text-brand" />
        建议记住
      </div>
      <p className="text-sm whitespace-pre-wrap wrap-anywhere">{note.content}</p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-[11px] wrap-anywhere text-secondary">
          确认后，{botName} 会在其他对话中使用这条记忆。
        </span>
        <button
          type="button"
          className={uiButton.secondary}
          disabled={pending || disabled}
          onClick={() => void review(false)}
        >
          忽略
        </button>
        <button
          type="button"
          className={uiButton.primary}
          disabled={pending || disabled}
          onClick={() => void review(true)}
        >
          记入长期记忆
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-accent">
          {error}
        </p>
      )}
    </section>
  );
}
