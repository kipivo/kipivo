import { useCallback, useRef, useState } from "react";
import type { KipivoClient } from "@kipivo/client";
import type { Project, Run, Checkpoint } from "@kipivo/protocol/domain";
import { createApprovalInbox } from "@kipivo/features/approvals";
import { type GoalSummaryItem, type MemorySummaryItem } from "@kipivo/features/cockpit/web";
import {
  readPersistedWorkspaceSeq,
  writePersistedWorkspaceSeq,
} from "../../adapters/workspace-seq-storage";

export function useWorkspaceSnapshot(
  client: KipivoClient,
  userId: string | undefined,
  selected: string | undefined,
) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [goals, setGoals] = useState<GoalSummaryItem[]>([]);
  const [memory, setMemory] = useState<MemorySummaryItem[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string>("run_active");
  const syncId = useRef(0);
  const syncWorkspace = useRef(selected);
  const [inbox, setInbox] = useState(() => createApprovalInbox());
  const syncWorkspaceState = useCallback(
    async (wsId: string) => {
      // A late approval or cancel response for a previous Bot must not replace the active snapshot.
      if (wsId !== syncWorkspace.current) return;
      const request = ++syncId.current;
      const persistedSeq = readPersistedWorkspaceSeq(JSON.stringify([userId, wsId]));
      if (client.cursors.getCursor(wsId) < persistedSeq) {
        client.cursors.reset(wsId, persistedSeq);
      }
      // Establish the cursor before taking snapshots so an event cannot be
      // acknowledged after an older snapshot has already been read.
      await client.catchUpWorkspace(wsId);
      if (request !== syncId.current || syncWorkspace.current !== wsId) return;
      const [projList, runList, cpList, goalList, memList, approvals] = await Promise.all([
        client.rpc.projects.list({ workspaceId: wsId }),
        client.rpc.runs.list({ workspaceId: wsId }),
        client.rpc.checkpoints.list({ workspaceId: wsId }),
        client.rpc.goals.list({ workspaceId: wsId }),
        client.rpc.memory.list({ workspaceId: wsId }),
        client.rpc.approvals.list({ workspaceId: wsId }),
      ]);
      if (request !== syncId.current || syncWorkspace.current !== wsId) return;
      const latestSeq = client.cursors.getCursor(wsId);
      if (latestSeq > persistedSeq) {
        writePersistedWorkspaceSeq(JSON.stringify([userId, wsId]), latestSeq);
      }
      setProjects(projList);
      setRuns(runList);
      setCheckpoints(cpList);
      setGoals(goalList);
      setMemory(memList);
      setInbox({ pending: approvals.filter((a) => a.status === "pending") });
      setActiveRunId((prev) =>
        runList.some((r) => r.id === prev) ? prev : (runList.at(-1)?.id ?? "run_active"),
      );
    },
    [client, userId],
  );

  function changeWorkspace(workspaceId: string, runId?: string) {
    // Invalidate in-flight snapshots even when switching back before they resolve.
    syncId.current++;
    syncWorkspace.current = workspaceId;
    setActiveWorkspaceId(workspaceId);
    if (!runId) setActiveRunId("run_active");
    setProjects([]);
    setRuns([]);
    setGoals([]);
    setMemory([]);
    setCheckpoints([]);
    setInbox(createApprovalInbox());
  }
  return {
    projects,
    runs,
    checkpoints,
    goals,
    setGoals,
    memory,
    setMemory,
    activeWorkspaceId,
    setActiveWorkspaceId,
    activeRunId,
    setActiveRunId,
    inbox,
    setInbox,
    syncWorkspace,
    syncWorkspaceState,
    changeWorkspace,
  };
}
