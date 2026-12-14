import { createCockpitStore, type SearchHitItem } from "../../stores/cockpit-store";
import { openOrFocusPane } from "@kipivo/features/cockpit";
import { useStore } from "zustand";
import { useRunCommands } from "./use-run-commands";
import { useRunReview } from "./use-run-review";
import { useBotActivity } from "../bot/use-bot-activity";
import { type BotDestination } from "../../lib/bot-types";
import { useTranslations } from "@kipivo/i18n/desktop";

import { useCockpitModels } from "./use-cockpit-models";
import { useCockpitSession } from "./use-cockpit-session";
import { useFloatingChat } from "./use-floating-chat";
import { useCockpitStream } from "./use-cockpit-stream";
import { useCockpitPanes } from "./use-cockpit-panes";
import {
  ONBOARDING_STORAGE_KEY,
  isTauriRuntime,
  readOnboardingDone,
} from "../../adapters/desktop-session";
import { resolveProject } from "../../lib/task-target";
import { useEffect, useState } from "react";
import type { DesktopAuthAccount } from "../../lib/desktop-account";
import { DesktopOnboardingGate } from "../onboarding/onboarding-gate";
export function useLocalCockpit({
  deskOpen,
  setDeskOpen,
  destination,
  openDestination,
  selected,
  initialProjectId,
  selectWorkspace,
  account,
  onLogin,
  onLogout,
}: {
  deskOpen: boolean;
  setDeskOpen: (open: boolean) => void;
  destination?: BotDestination;
  openDestination: (link: BotDestination) => void;
  selected?: string;
  initialProjectId?: string;
  selectWorkspace: (id?: string, projectId?: string) => void;
  account: DesktopAuthAccount | null;
  onLogin: (a: DesktopAuthAccount) => Promise<void>;
  onLogout: () => void;
}) {
  const t = useTranslations();
  const [ui] = useState(() =>
    createCockpitStore({
      onboardingDone: !!account && readOnboardingDone(account.user.id),
      botsOpen: !selected,
      projectId: initialProjectId,
    }),
  );
  const onboardingDone = useStore(ui.store, (s) => s.onboardingDone);
  const projectId = useStore(ui.store, (s) => s.projectId);
  const statusBanner = useStore(ui.store, (s) => s.statusBanner);
  const searchSummary = useStore(ui.store, (s) => s.searchSummary);
  const searchHits = useStore(ui.store, (s) => s.searchHits);
  const inlineRunIds = useStore(ui.store, (s) => s.inlineRunIds);
  const botsOpen = useStore(ui.store, (s) => s.botsOpen);
  const panel = useStore(ui.store, (s) => s.panel);
  const settingsTab = panel === "setup" ? null : panel;
  const {
    setOnboardingDone,
    setProjectId,
    setStatusBanner,
    setSearchResults,
    setInlineRunIds,
    setBotsOpen,
    setPanel,
    resetCockpit,
  } = ui;
  const {
    connected,
    client,
    userId,
    health,
    workspaces,
    addWorkspace,
    snapshot,
    refreshLocalCore,
    handleSignOut,
  } = useCockpitSession({ account, selected, setStatusBanner, selectWorkspace, onLogout, ui });
  const {
    projects,
    runs,
    addPreviewGoal,
    resolvePreviewConflict,
    activeWorkspaceId,
    activeRunId,
    setActiveRunId,
    inbox,
    coordinator,
    syncWorkspace,
    syncWorkspaceState,
    changeWorkspace,
  } = snapshot;
  const taskProject = resolveProject(projects, activeWorkspaceId, projectId);
  const activeRun = runs.find((r) => r.id === activeRunId);
  const showingBots = connected && botsOpen && !deskOpen;
  const inspectingBotRun = connected && !botsOpen && (!selected || activeWorkspaceId !== selected);

  useEffect(() => {
    if (!selected) return;
    if (initialProjectId) setProjectId(initialProjectId);
    if (selected === activeWorkspaceId) return;
    changeWorkspace(selected);
    setSearchResults(null, []);
    if (connected) void syncWorkspaceState(selected).catch(() => {});
  }, [
    selected,
    initialProjectId,
    activeWorkspaceId,
    connected,
    changeWorkspace,
    setProjectId,
    setSearchResults,
    syncWorkspaceState,
  ]);

  const openChat = useFloatingChat({
    userId,
    connected,
    onboardingDone,
    onError: setStatusBanner,
    onOpen(link) {
      ui.openBot();
      openDestination(link);
    },
  });
  const otherApprovals = inbox.pending.filter(
    (approval) =>
      approval.workspaceId === activeWorkspaceId &&
      !(botsOpen && connected && inlineRunIds.has(approval.runId)),
  );
  const activity = useBotActivity(client.rpc, connected && !!account, userId);

  const selection = useCockpitModels({
    client,
    connected,
    settingsOpen: !!settingsTab && settingsTab !== "account",
    ui,
  });
  const { profiles, models, modelSelectionMode } = selection;
  const stream = useCockpitStream({
    activeWorkspaceId,
    connected,
    userId,
    client,
    coordinator,
    setStatusBanner,
  });
  const { appendRunMessage } = stream;
  const commands = {
    client,
    connected,
    activeWorkspaceId,
    activeRunId,
    setStatusBanner,
    appendRunMessage,
    syncWorkspaceState,
  };

  const panes = useCockpitPanes({ ...commands, taskProject, ui });
  const runCommands = useRunCommands({
    ...commands,
    activeRun,
    models,
    selected,
    taskProject,
    modelSelectionMode,
    syncWorkspace,
    setActiveRunId,
  });

  const { refreshAfterCommand } = runCommands;
  const reviewState = useRunReview({ ...commands, runs });
  function handleCompleteOnboarding(
    selectedWorkspaceId: string | null,
    registeredProjectId?: string,
  ) {
    if (account && typeof window !== "undefined") {
      window.localStorage.setItem(`${ONBOARDING_STORAGE_KEY}:${account.user.id}`, "true");
    }
    if (!selectedWorkspaceId) {
      selectWorkspace();
      setBotsOpen(true);
    } else if (selectedWorkspaceId !== selected) {
      selectWorkspace(selectedWorkspaceId, registeredProjectId);
    } else if (connected && selectedWorkspaceId) {
      if (registeredProjectId) setProjectId(registeredProjectId);
      refreshAfterCommand(selectedWorkspaceId);
    }
    setPanel(null);
    setOnboardingDone(true);
  }

  const onboarding =
    !account || !onboardingDone || panel === "setup" ? (
      <DesktopOnboardingGate
        isTauri={isTauriRuntime()}
        connected={connected}
        health={health}
        workspaces={workspaces}
        account={account}
        client={client}
        onAuthenticated={onLogin}
        onRefreshCore={refreshLocalCore}
        activeWorkspaceId={selected ? activeWorkspaceId : null}
        onWorkspaceCreated={addWorkspace}
        onCompleteOnboarding={handleCompleteOnboarding}
        onSignOut={handleSignOut}
        onDismiss={onboardingDone ? () => setPanel(null) : undefined}
      />
    ) : null;
  if (!account || !onboardingDone) return { ready: false as const, onboarding };

  async function handleSearch(searchQuery: string) {
    const query = searchQuery.trim();
    if (!query) return;
    if (!connected || !activeWorkspaceId) {
      setSearchResults(t("cockpit.preview", { query }), []);
      return;
    }
    try {
      const hits = await client.rpc.search.query({
        workspaceId: activeWorkspaceId,
        query,
        limit: 10,
      });
      setSearchResults(
        hits.length > 0
          ? t("cockpit.found", { count: hits.length, query })
          : t("cockpit.searchNoResults", { query }),
        hits,
      );
    } catch {
      setStatusBanner(t("cockpit.searchError"));
    }
  }

  function handleSelectSearchHit(hit: SearchHitItem) {
    const kind = hit.entityType.toLowerCase();
    const matchedRun = runs.find((r) => r.id === hit.entityId);
    if (matchedRun) {
      setActiveRunId(matchedRun.id);
      panes.setCockpit((s) =>
        openOrFocusPane(s, { id: "tab_chat", kind: "chat", resourceId: matchedRun.id }),
      );
    } else if (kind.includes("goal") || kind.includes("memory")) {
      panes.setCockpit((s) =>
        openOrFocusPane(s, { id: "tab_goals", kind: "goals", resourceId: "ws_goals" }),
      );
    } else if (kind.includes("checkpoint")) {
      panes.setCockpit((s) =>
        openOrFocusPane(s, {
          id: "tab_cp_search",
          kind: "checkpoints",
          resourceId: activeRunId,
        }),
      );
    } else if (kind.includes("review") || kind.includes("diff")) {
      panes.setCockpit((s) =>
        openOrFocusPane(s, { id: "tab_diff", kind: "diff", resourceId: activeRunId }),
      );
    } else {
      panes.setCockpit((s) =>
        openOrFocusPane(s, { id: "tab_chat", kind: "chat", resourceId: activeRunId }),
      );
    }
    setSearchResults(null, []);
  }

  function activateBot(workspaceId: string, runId?: string) {
    if (runId) {
      setBotsOpen(false);
      if (activeWorkspaceId === workspaceId) setActiveRunId(runId);
    }
    if (activeWorkspaceId === workspaceId) {
      if (runId) refreshAfterCommand(workspaceId);
      return;
    }
    changeWorkspace(workspaceId, runId);
    setSearchResults(null, []);
    refreshAfterCommand(workspaceId);
  }

  async function handleCreateGoal(title: string) {
    if (!connected || !activeWorkspaceId) {
      addPreviewGoal({ goalId: `goal_${Date.now()}`, title, kind: "outcome", state: "active" });
      return;
    }
    await client.rpc.goals.create({ workspaceId: activeWorkspaceId, title });
    await syncWorkspaceState(activeWorkspaceId);
  }

  async function handleResolveMemoryConflict(key: string, chosenValue: string) {
    if (!connected || !activeWorkspaceId) {
      resolvePreviewConflict(key, chosenValue);
      return;
    }
    await client.rpc.memory.resolveConflict({
      workspaceId: activeWorkspaceId,
      key,
      chosenValue,
      sourceRef: "desktop-cockpit",
    });
    await syncWorkspaceState(activeWorkspaceId);
  }

  return {
    ready: true as const,
    statusBanner,
    searchSummary,
    searchHits,
    handleSelectSearchHit,
    inspectingBotRun,
    setStatusBanner,
    dismissNotice: ui.dismissNotice,
    t,
    deskOpen,
    otherApprovals,
    client,
    selected,
    showingBots,
    activity,
    account,
    setPanel,
    setBotsOpen,
    openDestination,
    setDeskOpen,
    activateBot,
    openChat,
    refreshLocalCore,
    destination,
    connected,
    setInlineRunIds,
    profiles,
    taskProject,

    snapshot,
    panes,
    stream,
    runCommands,
    reviewState,
    handleCreateGoal,
    handleResolveMemoryConflict,
    settingsTab,
    onboarding,
    handleSignOut,
    health,
    header: {
      t,
      deskOpen,
      selectWorkspace,
      setDeskOpen,
      setPanel,
      connected,
      activity,
      showingBots,
      setBotsOpen,
      selected,
      workspaces,
      client,
      account,
      openDestination,
      ui,
      handleSearch,
    },
    sidebar: {
      t,
      setPanel,
      workspaces,
      activeWorkspaceId,
      selectWorkspace,
      runs,
      activeRunId,
      setBotsOpen,
      setActiveRunId,
      inspectingBotRun,
      resetCockpit,

      ...panes,
    },
    runChat: {
      stream: stream.store,
      activeRunId,
      t,
      activeRun,
      selection,
      runCommands,
      connected,
      inspectingBotRun,
      projects,
      taskProject,
      setProjectId,
      setPanel,
      ui,
    },
  };
}
export type LocalCockpitState = Extract<ReturnType<typeof useLocalCockpit>, { ready: true }>;
