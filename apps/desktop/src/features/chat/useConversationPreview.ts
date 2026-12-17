import { chatClient } from "./bridge";
import { useEffect, useMemo, useState } from "react";
import { isMyGo } from "mygo-runtime";
import type { ConversationPreview } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

type Result = { key: object; preview?: ConversationPreview; error?: string };

export function useConversationPreview(current: string, id?: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  // A fresh lookup of the same ID after removal must not reuse a prior result.
  const key = useMemo(() => ({ current, id, attempt }), [current, id, attempt]);
  const self = current === id;
  useEffect(() => {
    if (!id || self) return;
    const controller = new AbortController();
    async function load(target: string) {
      if (!isMyGo()) {
        setResult({ key, error: "请在桌面应用中预览会话。" });
        return;
      }
      try {
        const preview = await chatClient.query(
          "conversation.preview",
          { conversationId: target },
          controller.signal,
        );
        if (preview.id !== target) throw new Error("unexpected conversation");
        if (!controller.signal.aborted) setResult({ key, preview });
      } catch (cause) {
        if (!controller.signal.aborted)
          setResult({ key, error: formatAppError(cause, "无法预览此会话，请检查 ID 后重试。") });
      }
    }
    void load(id);
    return () => {
      controller.abort();
    };
  }, [id, key, self]);

  const value = result?.key === key ? result : undefined;
  return {
    preview: value?.preview,
    error: self ? "这是当前会话，请选择其他会话。" : value?.error,
    retry: self ? undefined : () => setAttempt((n) => n + 1),
  };
}
