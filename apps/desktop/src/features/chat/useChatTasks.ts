import { useCallback, useEffect, useMemo, useState } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import type { TaskState } from "../../mygo.gen";
import { taskClient } from "../tasks/bridge";

// The plan panel and inline memory review share one branch read. A response
// from an earlier visit cannot replace the current selection, even on return.
export function useChatTasks(
  id: string | undefined,
  revision: number | undefined,
  active: boolean,
  planVersion: number,
) {
  const selection = useMemo(
    () => (id && revision !== undefined && !active ? { conversationId: id, revision } : null),
    [id, revision, active],
  );
  const [loaded, setLoaded] = useState<{
    selection: NonNullable<typeof selection>;
    planVersion: number;
    state?: TaskState;
  }>();
  useEffect(() => {
    if (!selection) return;
    return readOnMount(
      (signal) => taskClient.query("state", selection, signal),
      (value) => setLoaded({ selection, planVersion, state: value?.plan ? value : undefined }),
      () => setLoaded({ selection, planVersion }),
    );
  }, [selection, planVersion]);
  const current = loaded?.selection === selection ? loaded : undefined;
  const state = current?.state;
  const proposal = state?.candidates.find((note) => note.proposalId);
  const { proposalId, expiresAtMs } = proposal ?? {};
  const removeProposal = useCallback(() => {
    if (!proposalId) return;
    setLoaded((prev) => {
      if (prev?.selection !== selection || !prev.state) return prev;
      const candidates = prev.state.candidates.filter((note) => note.proposalId !== proposalId);
      return { ...prev, state: { ...prev.state, candidates } };
    });
  }, [selection, proposalId]);
  useEffect(() => {
    if (!expiresAtMs) return;
    const timer = window.setTimeout(removeProposal, Math.max(0, expiresAtMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [removeProposal, expiresAtMs]);

  function update(value: TaskState) {
    setLoaded((prev) => (prev?.selection === selection ? { ...prev, state: value } : prev));
  }
  return {
    state,
    proposal,
    removeProposal,
    error: !!current && !state,
    currentPlan: current?.planVersion === planVersion ? state?.plan : undefined,
    update,
  };
}
