import { createStore } from "zustand/vanilla";
import {
  appendBoundedPty,
  MAX_MESSAGES_PER_RUN,
  MAX_TOOL_CARDS_PER_RUN,
  type StreamBatchPayload,
  type ToolCallCard,
} from "@kipivo/features/stream";

type StreamState = {
  messagesByRun: Record<string, string[]>;
  toolCardsByRun: Record<string, ToolCallCard[]>;
  ptyScreensById: Record<string, string>;
  flush: (batch: StreamBatchPayload) => void;
  appendRunMessage: (runId: string, line: string) => void;
  setPtySnapshot: (ptyId: string, text: string) => void;
  startTool: (runId: string, card: ToolCallCard) => void;
  finishTool: (runId: string, id: string, failed: boolean) => void;
};

// One store per workspace subscription. Late callbacks only see their own store.
export function createStreamStore() {
  return createStore<StreamState>()((set) => ({
    messagesByRun: {},
    toolCardsByRun: {},
    ptyScreensById: {},
    flush: ({ tokenDeltasByRun, ptyDeltasById }) =>
      set((state) => {
        if (!tokenDeltasByRun.size && !ptyDeltasById.size) return state;
        const messagesByRun = tokenDeltasByRun.size
          ? { ...state.messagesByRun }
          : state.messagesByRun;
        const ptyScreensById = ptyDeltasById.size
          ? { ...state.ptyScreensById }
          : state.ptyScreensById;
        for (const [runId, delta] of tokenDeltasByRun) {
          const list = messagesByRun[runId] ?? [];
          const last = list.at(-1);
          messagesByRun[runId] = last?.startsWith("[agent] ")
            ? [...list.slice(0, -1), last + delta]
            : [...list, "[agent] " + delta].slice(-MAX_MESSAGES_PER_RUN);
        }
        for (const [id, delta] of ptyDeltasById) {
          ptyScreensById[id] = appendBoundedPty(ptyScreensById[id] ?? "", delta);
        }
        return { messagesByRun, ptyScreensById };
      }),
    appendRunMessage: (id, line) =>
      set(({ messagesByRun }) => ({
        messagesByRun: {
          ...messagesByRun,
          [id]: [...(messagesByRun[id] ?? []), line].slice(-MAX_MESSAGES_PER_RUN),
        },
      })),
    setPtySnapshot: (id, text) =>
      set(({ ptyScreensById }) => ({
        ptyScreensById: { ...ptyScreensById, [id]: appendBoundedPty("", text) },
      })),
    startTool: (id, card) =>
      set(({ toolCardsByRun }) => ({
        toolCardsByRun: {
          ...toolCardsByRun,
          [id]: [...(toolCardsByRun[id] ?? []), card].slice(-MAX_TOOL_CARDS_PER_RUN),
        },
      })),
    finishTool: (runId, id, failed) =>
      set(({ toolCardsByRun }) => ({
        toolCardsByRun: {
          ...toolCardsByRun,
          [runId]: (toolCardsByRun[runId] ?? []).map((card) =>
            card.id === id ? { ...card, status: failed ? "error" : "done" } : card,
          ),
        },
      })),
  }));
}
export type StreamStore = ReturnType<typeof createStreamStore>;
