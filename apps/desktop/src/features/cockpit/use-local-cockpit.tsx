import { useRunCommands } from "./use-run-commands";
import { useRunReview } from "./use-run-review";
import { useBotActivity } from "../bot/use-bot-activity";
import { type BotDestination } from "../bot/bot-quick-access";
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
import { useState } from "react";
import { DesktopOnboardingGate, type DesktopAuthAccount } from "../onboarding/onboarding-gate";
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
  const [onboardingDone, setOnboardingDone] = useState(
    () => !!account && readOnboardingDone(account.user.id),
  );

  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const {
    connected,
    client,
    userId,
    health,
    workspaces,
    setWorkspaces,
    snapshot,
    refreshLocalCore,
    handleSignOut,
  } = useCockpitSession({ account, selected, setStatusBanner, selectWorkspace, onLogout });
  const {
    projects,
    runs,
    setGoals,
    setMemory,
    activeWorkspaceId,
    activeRunId,
    setActiveRunId,
    inbox,
    setInbox,
    syncWorkspace,
    syncWorkspaceState,
    changeWorkspace,
  } = snapshot;
  const [projectId, setProjectId] = useState(initialProjectId);
  const taskProject = resolveProject(projects, activeWorkspaceId, projectId);
  const [promptInput, setPromptInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchSummary, setSearchSummary] = useState<string | null>(null);
  const activeRun = runs.find((r) => r.id === activeRunId);
  const [inlineRunIds, setInlineRunIds] = useState<ReadonlySet<string>>(new Set());
  const [botsOpen, setBotsOpen] = useState(!selected);
  const showingBots = connected && botsOpen && !deskOpen;
  const inspectingBotRun = connected && !selected && !botsOpen;
  const [settingsOpen, setSettingsOpen] = useState(false);

  const openChat = useFloatingChat({
    userId,
    connected,
    onboardingDone,
    onError: setStatusBanner,
    onOpen(link) {
      setSettingsOpen(false);
      setBotsOpen(true);
      openDestination(link);
    },
  });
  const otherApprovals = inbox.pending.filter(
    (approval) =>
      approval.workspaceId === activeWorkspaceId &&
      !(botsOpen && connected && inlineRunIds.has(approval.runId)),
  );
  const activity = useBotActivity(client.rpc, connected && !!account, userId);

  const selection = useCockpitModels(client, connected, settingsOpen);
  const { profiles, models, modelSelectionMode } = selection;
  const stream = useCockpitStream({
    activeWorkspaceId,
    connected,
    userId,
    client,
    syncWorkspaceState,
    setInbox,
    setStatusBanner,
  });
  const { messagesByRun, toolCardsByRun, appendRunMessage } = stream;
  const commands = {
    client,
    connected,
    activeWorkspaceId,
    activeRunId,
    setStatusBanner,
    appendRunMessage,
    syncWorkspaceState,
  };

  const panes = useCockpitPanes({ ...commands, taskProject });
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
    } else if (selectedWorkspaceId !== activeWorkspaceId) {
      selectWorkspace(selectedWorkspaceId, registeredProjectId);
    } else if (connected && selectedWorkspaceId) {
      if (registeredProjectId) setProjectId(registeredProjectId);
      refreshAfterCommand(selectedWorkspaceId);
    }
    setOnboardingDone(true);
  }

  // Strict Gate: Unauthenticated OR First-Run Onboarding incomplete -> block main Cockpit
  if (!account || !onboardingDone) {
    return {
      ready: false as const,
      onboarding: (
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
          onWorkspaceCreated={(created) => setWorkspaces((prev) => [...prev, created])}
          onCompleteOnboarding={handleCompleteOnboarding}
          onSignOut={() => void handleSignOut()}
        />
      ),
    };
  }

  async function handleSearch() {
    if (!searchQuery.trim()) return;
    if (!connected || !activeWorkspaceId) {
      setSearchSummary(t("cockpit.preview", { query: searchQuery }));
      return;
    }
    const hits = await client.rpc.search.query({
      workspaceId: activeWorkspaceId,
      query: searchQuery,
      limit: 10,
    });
    setSearchSummary(t("cockpit.found", { count: hits.length, query: searchQuery }));
  }

  function activateBot(workspaceId: string, runId?: string) {
    if (runId) {
      setBotsOpen(false);
      setActiveRunId(runId);
    }
    if (activeWorkspaceId === workspaceId) {
      if (runId) refreshAfterCommand(workspaceId);
      return;
    }
    changeWorkspace(workspaceId, runId);
    setSearchSummary(null);
    refreshAfterCommand(workspaceId);
  }

  async function handleCreateGoal(title: string) {
    if (!connected || !activeWorkspaceId) {
      setGoals((prev) => [
        ...prev,
        { goalId: `goal_${Date.now()}`, title, kind: "outcome", state: "active" },
      ]);
      return;
    }
    await client.rpc.goals.create({ workspaceId: activeWorkspaceId, title });
    await syncWorkspaceState(activeWorkspaceId);
  }

  async function handleResolveMemoryConflict(key: string, chosenValue: string) {
    if (!connected || !activeWorkspaceId) {
      setMemory((prev) =>
        prev.map((m) =>
          m.key === key ? { ...m, value: chosenValue, conflict: false, conflictingValues: [] } : m,
        ),
      );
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
    setStatusBanner,
    setSearchSummary,
    t,
    deskOpen,
    otherApprovals,
    client,
    selected,
    showingBots,
    activity,
    account,
    setSettingsOpen,
    setBotsOpen,
    openDestination,
    setDeskOpen,
    activateBot,
    openChat,
    refreshLocalCore,
    selectWorkspace,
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
    settingsOpen,
    health,
    header: {
      t,
      deskOpen,
      selectWorkspace,
      setDeskOpen,
      setSettingsOpen,
      connected,
      activity,
      showingBots,
      setBotsOpen,
      selected,
      workspaces,
      setOnboardingDone,
      client,
      account,
      openDestination,
      searchQuery,
      setSearchQuery,
      handleSearch,
      handleSignOut,
    },
    sidebar: {
      t,
      workspaces,
      activeWorkspaceId,
      selectWorkspace,
      runs,
      activeRunId,
      setBotsOpen,
      setActiveRunId,
      inspectingBotRun,

      ...panes,
    },
    runChat: {
      messagesByRun,
      activeRunId,
      t,
      toolCardsByRun,
      activeRun,
      selection,
      runCommands,
      connected,
      inspectingBotRun,
      projects,
      taskProject,
      setProjectId,
      setOnboardingDone,
      setSettingsOpen,
      promptInput,
      setPromptInput,
    },
  };
}
export type LocalCockpitState = Extract<ReturnType<typeof useLocalCockpit>, { ready: true }>;
