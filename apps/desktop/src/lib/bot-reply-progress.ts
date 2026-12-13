import { createStore } from "zustand/vanilla";
import type { BotQuestion } from "@kipivo/protocol/domain";

export type ReplyRequest = Pick<BotQuestion, "workspaceId" | "botId" | "requestId">;
type ReadProgress = (scope: ReplyRequest & { afterLength: number }) => Promise<string | null>;

// Only the reply bubble subscribes. Stop watching on unmount without cancelling
// the actual send, which owns completion, retries and the final stored turn.
export function createReplyProgress() {
  const store = createStore(() => ({ partial: "", slow: false }));
  function watch(
    { workspaceId, botId, requestId }: ReplyRequest,
    read: ReadProgress,
    onFirst?: () => void,
  ) {
    let active = true;
    let registrationDelay = 40;
    let timer: ReturnType<typeof setTimeout>;
    const markSlow = () => store.setState({ slow: true });
    let idle = setTimeout(markSlow, 8000);
    async function next() {
      const { partial } = store.getState();
      let delay = 60;
      try {
        const text = await read({ workspaceId, botId, requestId, afterLength: partial.length });
        if (!active) return;
        if (text && text !== partial) {
          if (!partial.trim() && text.trim()) onFirst?.();
          clearTimeout(idle);
          idle = setTimeout(markSlow, 8000);
          store.setState({ partial: text, slow: false });
        }
        // A read can reach the daemon before the send is registered.
        if (text === null) {
          delay = registrationDelay;
          registrationDelay = Math.min(600, registrationDelay * 2);
        } else {
          registrationDelay = 40;
        }
      } catch {
        // Losing the preview must never start a second model call.
        delay = 600;
      }
      if (active) timer = setTimeout(next, delay);
    }
    void next();
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(idle);
    };
  }
  return { store, watch };
}
