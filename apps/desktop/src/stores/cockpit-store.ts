import { createStore } from "zustand/vanilla";
import { createCockpitState, splitPane, type CockpitState } from "@kipivo/features/cockpit";
import type { KipivoClient } from "@kipivo/client";
import type { CoreHealthSnapshot } from "../lib/desktop-account";
import type { ModelSelectionMode, Workspace } from "@kipivo/protocol/domain";

function initialLayout() {
  const base = createCockpitState([
    { id: "tab_chat", kind: "chat", resourceId: "run_active" },
    { id: "tab_pty", kind: "pty", resourceId: "pty_active" },
    { id: "tab_goals", kind: "goals", resourceId: "ws_goals" },
  ]);
  return splitPane(base, "pane_root", "horizontal", "pane_diff", {
    id: "tab_diff",
    kind: "diff",
    resourceId: "run_active",
  });
}

type Profiles = Awaited<ReturnType<KipivoClient["rpc"]["providers"]["list"]>>;
export type SearchHitItem = Awaited<ReturnType<KipivoClient["rpc"]["search"]["query"]>>[number];
export type SettingsTab = "account" | "models" | "keys" | "mcp" | "pairing" | "maintenance";
type InitialView = { onboardingDone: boolean; botsOpen: boolean; projectId?: string };

export function createCockpitStore(initial: InitialView) {
  const store = createStore(() => ({
    ...initial,
    panel: null as SettingsTab | "setup" | null,
    health: null as CoreHealthSnapshot | null,
    workspaces: [] as Workspace[],
    profiles: null as Profiles | null,
    modelsFailed: false,
    statusBanner: null as string | null,
    searchSummary: null as string | null,
    searchHits: [] as SearchHitItem[],
    searchQuery: "",
    promptInput: "",
    inlineRunIds: new Set<string>() as ReadonlySet<string>,
    cockpit: initialLayout(),
    modelSelectionMode: "pinned" as ModelSelectionMode,
    pinnedModel: undefined as string | undefined,
  }));
  const set = store.setState;
  return {
    store,
    connected: (health: CoreHealthSnapshot, workspaces: Workspace[]) => set({ health, workspaces }),
    disconnected: () => set({ health: null }),
    addWorkspace: (workspace: Workspace) =>
      set((s) => ({ workspaces: [...s.workspaces, workspace] })),
    startModels: () => set({ profiles: null, modelsFailed: false }),
    loadedModels: (profiles: Profiles) => set({ profiles, modelsFailed: false }),
    failModels: () => set({ modelsFailed: true }),
    setCockpit: (reduce: (state: CockpitState) => CockpitState) =>
      set((s) => ({ cockpit: reduce(s.cockpit) })),
    resetCockpit: () => set({ cockpit: initialLayout() }),
    setOnboardingDone: (onboardingDone: boolean) => set({ onboardingDone }),
    setBotsOpen: (botsOpen: boolean) => set({ botsOpen }),
    setProjectId: (projectId: string | undefined) => set({ projectId }),
    setPanel: (panel: SettingsTab | "setup" | null) => set({ panel }),
    setStatusBanner: (statusBanner: string | null) => set({ statusBanner }),
    setSearchSummary: (searchSummary: string | null) => set({ searchSummary }),
    setSearchResults: (searchSummary: string | null, searchHits: SearchHitItem[]) =>
      set({ searchSummary, searchHits }),
    setSearchQuery: (searchQuery: string) => set({ searchQuery }),
    setPromptInput: (promptInput: string) => set({ promptInput }),
    setInlineRunIds: (inlineRunIds: ReadonlySet<string>) => set({ inlineRunIds }),
    setPinnedModel: (pinnedModel: string) => set({ pinnedModel }),
    setModelSelectionMode: (modelSelectionMode: ModelSelectionMode) => set({ modelSelectionMode }),
    openBot: () => set({ botsOpen: true }),
    dismissNotice: () => set({ statusBanner: null, searchSummary: null, searchHits: [] }),
  };
}
export type CockpitStore = ReturnType<typeof createCockpitStore>;
