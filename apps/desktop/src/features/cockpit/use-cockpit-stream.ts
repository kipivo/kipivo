import { useWorkspaceEvents } from "../../hooks/use-workspace-events";
import { appendBoundedPty, MAX_MESSAGES_PER_RUN, type ToolCallCard } from "@kipivo/features/stream";

import { useState, useCallback } from "react";
type StreamOptions = Omit<
  Parameters<typeof useWorkspaceEvents>[0],
  "setMessagesByRun" | "setPtyScreensById" | "setToolCardsByRun"
>;
export function useCockpitStream(options: StreamOptions) {
  const [messagesByRun, setMessagesByRun] = useState<Record<string, string[]>>({});
  const [toolCardsByRun, setToolCardsByRun] = useState<Record<string, ToolCallCard[]>>({});
  const [ptyScreensById, setPtyScreensById] = useState<Record<string, string>>({});
  const appendRunMessage = useCallback((runId: string, line: string) => {
    setMessagesByRun((prev) => {
      const existing = prev[runId] ?? [];
      const next = [...existing, line].slice(-MAX_MESSAGES_PER_RUN);
      return { ...prev, [runId]: next };
    });
  }, []);

  const setPtySnapshot = useCallback((ptyId: string, delta: string) => {
    setPtyScreensById((prev) => ({
      ...prev,
      [ptyId]: appendBoundedPty("", delta),
    }));
  }, []);

  const terminalEpoch = useWorkspaceEvents({
    ...options,
    setMessagesByRun,
    setPtyScreensById,
    setToolCardsByRun,
  });
  return {
    messagesByRun,
    toolCardsByRun,
    ptyScreensById,
    terminalEpoch,
    setPtySnapshot,
    appendRunMessage,
  };
}
