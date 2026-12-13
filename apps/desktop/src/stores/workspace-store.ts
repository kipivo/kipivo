import { createStore } from "zustand/vanilla";
import { createApprovalInbox } from "@kipivo/features/approvals";
import type { Project, Run, Checkpoint } from "@kipivo/protocol/domain";
import type { GoalSummaryItem, MemorySummaryItem } from "@kipivo/features/cockpit/web";

export type Snapshot = {
  projects: Project[];
  runs: Run[];
  checkpoints: Checkpoint[];
  goals: GoalSummaryItem[];
  memory: MemorySummaryItem[];
  inbox: ReturnType<typeof createApprovalInbox>;
};
function emptySnapshot(): Snapshot {
  return {
    projects: [],
    runs: [],
    checkpoints: [],
    goals: [],
    memory: [],
    inbox: createApprovalInbox(),
  };
}
export function createWorkspaceStore() {
  const store = createStore(() => ({
    ...emptySnapshot(),
    activeWorkspaceId: null as string | null,
    activeRunId: "run_active",
  }));
  const update = store.setState;
  return {
    store,
    changeWorkspace(activeWorkspaceId: string, activeRunId = "run_active") {
      update({ ...emptySnapshot(), activeWorkspaceId, activeRunId });
    },
    applySnapshot(workspaceId: string, snapshot: Partial<Snapshot>) {
      update((state) => {
        if (state.activeWorkspaceId !== workspaceId) return state;
        if (!snapshot.runs) return snapshot;
        const activeRunId = snapshot.runs.some((run) => run.id === state.activeRunId)
          ? state.activeRunId
          : (snapshot.runs.at(-1)?.id ?? "run_active");
        return { ...snapshot, activeRunId };
      });
    },
    setActiveWorkspaceId: (activeWorkspaceId: string) => update({ activeWorkspaceId }),
    setActiveRunId: (activeRunId: string) => update({ activeRunId }),
    addPreviewGoal: (goal: GoalSummaryItem) => update((s) => ({ goals: [...s.goals, goal] })),
    resolvePreviewConflict: (key: string, value: string) =>
      update((s) => ({
        memory: s.memory.map((m) =>
          m.key === key ? { ...m, value, conflict: false, conflictingValues: [] } : m,
        ),
      })),
  };
}
