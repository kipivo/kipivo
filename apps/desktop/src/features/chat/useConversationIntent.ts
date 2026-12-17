import { useEffect, useMemo, useState } from "react";
import { isMyGo } from "mygo-runtime";
import type { ConversationIntentInput } from "../../mygo.gen";
import { chatClient } from "./bridge";
import type { ConversationMode } from "./conversation-address";

type Result = {
  request: ConversationIntentInput;
  mode: ConversationMode | null;
  failed?: boolean;
};

export function useConversationIntent(
  currentId: string,
  targetId: string,
  model: { providerId: string; modelId: string } | undefined,
  task: string | null,
) {
  const { providerId, modelId } = model ?? {};
  const [result, setResult] = useState<Result>();
  // Identity distinguishes even A → B → A edits and invalidates an old
  // suggestion synchronously, before effect cleanup runs.
  const request = useMemo(
    () =>
      task && providerId && modelId ? { currentId, targetId, providerId, modelId, task } : null,
    [currentId, targetId, providerId, modelId, task],
  );
  useEffect(() => {
    if (!request || !isMyGo()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const label = await chatClient.invoke("conversation.intent", request, controller.signal);
        const mode = label === "send" ? "@" : label === "quote" ? "#" : null;
        if (!controller.signal.aborted) setResult({ request, mode });
      } catch {
        if (!controller.signal.aborted) setResult({ request, mode: null, failed: true });
      }
    }, 900);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [request]);
  const current = result?.request === request ? result : undefined;
  return { mode: current?.mode ?? null, pending: !!request && !current, failed: current?.failed };
}
