import { useEffect, useMemo, useRef, useState } from "react";
import type { KipivoClient } from "@kipivo/client";
import { useStore } from "zustand";
import { useTranslations } from "@kipivo/i18n/desktop";
import { createWorkspaceStore, type Snapshot } from "../../stores/workspace-store";
import { createWorkspaceSync, type WorkspaceSlice } from "../../lib/workspace-sync";
import {
  readPersistedWorkspaceSeq,
  writePersistedWorkspaceSeq,
} from "../../adapters/workspace-seq-storage";

async function readSnapshot(
  client: KipivoClient,
  workspaceId: string,
  slices: ReadonlySet<WorkspaceSlice>,
) {
  const { rpc } = client;
  const input = { workspaceId };
  const patch: Partial<Snapshot> = {};
  const reads: Record<WorkspaceSlice, () => Promise<void>> = {
    projects: async () => {
      patch.projects = await rpc.projects.list(input);
    },
    runs: async () => {
      patch.runs = await rpc.runs.list(input);
    },
    checkpoints: async () => {
      patch.checkpoints = await rpc.checkpoints.list(input);
    },
    goals: async () => {
      patch.goals = await rpc.goals.list(input);
    },
    memory: async () => {
      patch.memory = await rpc.memory.list(input);
    },
    approvals: async () => {
      const approvals = await rpc.approvals.list(input);
      patch.inbox = { pending: approvals.filter((a) => a.status === "pending") };
    },
  };
  await Promise.all(Array.from(slices, (key) => reads[key]()));
  return patch;
}

export function useWorkspaceSnapshot(
  client: KipivoClient,
  userId: string | undefined,
  selected: string | undefined,
  onError: (message: string) => void,
) {
  const [workspace] = useState(createWorkspaceStore);
  const syncWorkspace = useRef(selected);
  const t = useTranslations();
  const failure = useRef(() => onError(t("cockpit.refreshError")));
  useEffect(() => {
    failure.current = () => onError(t("cockpit.refreshError"));
  }, [onError, t]);
  const coordinator = useMemo(() => {
    const key = (id: string) => JSON.stringify([userId, id]);
    return createWorkspaceSync({
      read: (id, slices) => readSnapshot(client, id, slices),
      apply: workspace.applySnapshot,
      cursor: (id) => Math.max(client.cursors.getCursor(id), readPersistedWorkspaceSeq(key(id))),
      commit: (id, seq) => {
        client.cursors.reset(id, seq);
        writePersistedWorkspaceSeq(key(id), seq);
      },
      onFailure: () => failure.current(),
    });
  }, [client, userId, workspace]);
  useEffect(() => {
    if (syncWorkspace.current) coordinator.select(syncWorkspace.current);
    return coordinator.reset;
  }, [coordinator]);
  function changeWorkspace(id: string, runId?: string) {
    syncWorkspace.current = id;
    coordinator.select(id);
    workspace.changeWorkspace(id, runId);
  }
  return {
    store: workspace.store,
    activeWorkspaceId: useStore(workspace.store, (s) => s.activeWorkspaceId),
    activeRunId: useStore(workspace.store, (s) => s.activeRunId),
    runs: useStore(workspace.store, (s) => s.runs),
    projects: useStore(workspace.store, (s) => s.projects),
    inbox: useStore(workspace.store, (s) => s.inbox),
    setActiveWorkspaceId: workspace.setActiveWorkspaceId,
    setActiveRunId: workspace.setActiveRunId,
    addPreviewGoal: workspace.addPreviewGoal,
    resolvePreviewConflict: workspace.resolvePreviewConflict,
    syncWorkspace,
    coordinator,
    syncWorkspaceState: coordinator.refresh,
    changeWorkspace,
  };
}
