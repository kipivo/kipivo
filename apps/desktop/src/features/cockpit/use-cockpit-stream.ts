import { useMemo } from "react";
import { useWorkspaceEvents } from "../../hooks/use-workspace-events";
import { createStreamStore } from "../../stores/stream-store";

type StreamOptions = Omit<Parameters<typeof useWorkspaceEvents>[0], "stream">;
export function useCockpitStream(options: StreamOptions) {
  const store = useMemo(createStreamStore, [options.userId, options.activeWorkspaceId]);
  const terminalEpoch = useWorkspaceEvents({ ...options, stream: store });
  return { store, terminalEpoch, appendRunMessage: store.getState().appendRunMessage };
}
