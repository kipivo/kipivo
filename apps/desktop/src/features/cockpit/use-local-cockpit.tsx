import { useWorkspaceSnapshot } from "./use-workspace-snapshot";
import { useRunCommands } from "./use-run-commands";
import { useRunReview } from "./use-run-review";
import { openTerminal } from "./workspace-terminal";
import { useWorkspaceEvents } from "../../hooks/use-workspace-events";
import {
  ONBOARDING_STORAGE_KEY,
  isTauriRuntime,
  readStoredAccount,
  readOnboardingDone,
  desktopClient,
} from "../../adapters/desktop-session";
import { useBotActivity } from "../bot/use-bot-activity";
import { type BotDestination } from "../bot/bot-quick-access";
import { useTranslations } from "@kipivo/i18n/desktop";
import { createAuthClient } from "@kipivo/auth/client";
import { KipivoClient } from "@kipivo/client";
import { createCockpitState, splitPane, type CockpitState } from "@kipivo/features/cockpit";

import type { ModelSelectionMode, Workspace } from "@kipivo/protocol/domain";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import {
  DesktopOnboardingGate,
  type CoreHealthSnapshot,
  type DesktopAuthAccount,
} from "../onboarding/onboarding-gate";
import { appendBoundedPty, MAX_MESSAGES_PER_RUN, type ToolCallCard } from "@kipivo/features/stream";
import { composerModels, resolveProject } from "../../lib/task-target";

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

  const [connected, setConnected] = useState(false);
  const [health, setHealth] = useState<CoreHealthSnapshot | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const userId = account?.user.id;
  const client = useMemo(() => desktopClient(userId), [userId]);

  const {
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
  } = useWorkspaceSnapshot(client, userId, selected);
  const [projectId, setProjectId] = useState(initialProjectId);
  const taskProject = resolveProject(projects, activeWorkspaceId, projectId);
  const [profiles, setProfiles] = useState<Awaited<
    ReturnType<KipivoClient["rpc"]["providers"]["list"]>
  > | null>(null);
  const models = useMemo(() => profiles && composerModels(profiles), [profiles]);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [promptInput, setPromptInput] = useState("");
  const [pinnedModel, setPinnedModel] = useState<string>();
  useEffect(() => {
    if (models?.length) setPinnedModel((current) => current ?? models[0]?.id);
  }, [models]);
  const [modelSelectionMode, setModelSelectionMode] = useState<ModelSelectionMode>("pinned");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchSummary, setSearchSummary] = useState<string | null>(null);
  const [messagesByRun, setMessagesByRun] = useState<Record<string, string[]>>({});
  const [toolCardsByRun, setToolCardsByRun] = useState<Record<string, ToolCallCard[]>>({});
  const activeRun = runs.find((r) => r.id === activeRunId);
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
  const [inlineRunIds, setInlineRunIds] = useState<ReadonlySet<string>>(new Set());
  const [botsOpen, setBotsOpen] = useState(!selected);
  const showingBots = connected && botsOpen && !deskOpen;
  const inspectingBotRun = connected && !selected && !botsOpen;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  function openChat() {
    if (!account || readStoredAccount()?.user.id !== account.user.id) return;
    void invoke("kipivo_open_chat", { userId: account.user.id }).catch(() =>
      setStatusBanner(t("desk.chatError")),
    );
  }
  const handleFloating = useEffectEvent((link?: BotDestination & { userId: string }) => {
    if (!account || readStoredAccount()?.user.id !== account.user.id) return;
    if (!link) {
      openChat();
      return;
    }
    if (link.userId !== account.user.id) return;
    setSettingsOpen(false);
    setBotsOpen(true);
    openDestination({ ...link, id: crypto.randomUUID(), threadId: link.threadId ?? undefined });
  });
  useEffect(() => {
    if (!account || !onboardingDone || !connected || !isTauriRuntime()) return;
    let live = true;
    const events = [
      listen("kipivo://floating-chat", () => {
        if (live) handleFloating();
      }),
      listen<BotDestination & { userId: string }>("kipivo://floating-open", (event) => {
        if (live) handleFloating(event.payload);
      }),
    ];
    return () => {
      live = false;
      for (const event of events) void event.then((remove) => remove()).catch(() => {});
    };
  }, [account?.user.id, connected, onboardingDone]);
  const otherApprovals = inbox.pending.filter(
    (approval) =>
      approval.workspaceId === activeWorkspaceId &&
      !(botsOpen && connected && inlineRunIds.has(approval.runId)),
  );
  const [cockpit, setCockpit] = useState<CockpitState>(() => {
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
  });

  const activity = useBotActivity(client.rpc, connected && !!account, userId);

  useEffect(() => {
    if (!connected || settingsOpen) return;
    let stale = false;
    setModelsFailed(false);
    setProfiles(null);
    void client.rpc.providers
      .list()
      .then((profiles) => {
        if (!stale) setProfiles(profiles);
      })
      .catch(() => {
        if (!stale) setModelsFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [client, connected, settingsOpen]);

  const refreshLocalCore = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await invoke("kipivo_auto_start_daemon", { userId });
      await client.connect();
      const healthSnap = await client.rpc.health();
      setHealth(healthSnap);
      const list = await client.rpc.workspaces.list();
      setWorkspaces(list);
      setConnected(true);
      const target = list.find((ws) => ws.id === selected);
      if (target && syncWorkspace.current === target.id) {
        setActiveWorkspaceId(target.id);
        await syncWorkspaceState(target.id);
      }
    } catch {
      setConnected(false);
      setHealth(null);
    }
  }, [client, selected, syncWorkspaceState]);

  useEffect(() => {
    if (account) void refreshLocalCore();
  }, [account?.user.id, refreshLocalCore]);
  useEffect(() => {
    if (!connected || !account) return;
    void client.rpc.botPlans
      .session({ source: "desktop", expiresAt: account.expiresAt })
      .catch(() => setStatusBanner(t("bot.sessionError")));
  }, [client, connected, account?.expiresAt]);

  // Wave 6.4: Live UDS SSE stream bridge with 40ms batching, per-run isolation,
  // bounded PTY ring buffers, persisted afterSeq cursor, and sequence gap recovery.
  const terminalEpoch = useWorkspaceEvents({
    activeWorkspaceId,
    connected,
    userId,
    client,
    syncWorkspaceState,
    setMessagesByRun,
    setPtyScreensById,
    setToolCardsByRun,
    setInbox,
    setStatusBanner,
  });

  const commands = {
    client,
    connected,
    activeWorkspaceId,
    activeRunId,
    setStatusBanner,
    appendRunMessage,
    syncWorkspaceState,
  };
  const {
    steerInput,
    steerPending,
    steerEnabled,
    editSteer,
    handleSendPrompt,
    handleCancelRun,
    handleLiveSteer,
    handleApprovalRespond,
    refreshAfterCommand,
  } = useRunCommands({
    ...commands,
    activeRun,
    models,
    selected,
    taskProject,
    modelSelectionMode,
    syncWorkspace,
    setActiveRunId,
  });
  const {
    review,
    reviewComments,
    reviewFailed,
    parsedDiff,
    handleSubmitReviewComment,
    handleResolveReviewComment,
    handleCheckpointFork,
    handleCheckpointRestore,
    reviewAction,
  } = useRunReview({ ...commands, runs });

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

  async function handleSignOut() {
    if (connected)
      await client.rpc.botPlans.session({ source: "desktop", expiresAt: null }).catch(() => {});
    selectWorkspace();
    onLogout();
    if (account)
      await createAuthClient({
        apiBaseUrl: account.apiBaseUrl,
        getAccessToken: () => account.accessToken ?? null,
      })
        .signOut()
        .catch(() => {});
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

  async function splitTerminal(pane: string, direction: "horizontal" | "vertical") {
    if (!taskProject || !connected) {
      setStatusBanner(t("cockpit.terminalUnavailable"));
      return;
    }
    try {
      const id = await openTerminal(client, taskProject);
      setCockpit((state) =>
        splitPane(state, pane, direction, "pane_" + id, {
          id: "tab_" + id,
          kind: "pty",
          title: "PTY " + id.slice(-4),
          resourceId: id,
        }),
      );
    } catch {
      setStatusBanner(t("cockpit.terminalError"));
    }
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
    syncWorkspaceState,
    selected,
    handleApprovalRespond,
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
    toolCardsByRun,
    destination,
    runs,
    inbox,
    connected,
    activeWorkspaceId,
    handleCancelRun,
    setInlineRunIds,
    refreshAfterCommand,
    profiles,
    setActiveRunId,
    cockpit,
    setCockpit,
    splitTerminal,
    taskProject,
    terminalEpoch,
    ptyScreensById,
    setPtySnapshot,
    activeRunId,
    review,
    reviewAction,
    reviewFailed,
    steerEnabled,
    parsedDiff,
    reviewComments,
    handleSubmitReviewComment,
    handleResolveReviewComment,
    checkpoints,
    handleCheckpointFork,
    handleCheckpointRestore,
    goals,
    memory,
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
      setCockpit,
      splitTerminal,
      cockpit,
    },
    runChat: {
      messagesByRun,
      activeRunId,
      t,
      toolCardsByRun,
      activeRun,
      modelSelectionMode,
      setModelSelectionMode,
      handleCancelRun,
      steerEnabled,
      steerPending,
      steerInput,
      editSteer,
      handleLiveSteer,
      connected,
      inspectingBotRun,
      projects,
      taskProject,
      setProjectId,
      setOnboardingDone,
      modelsFailed,
      models,
      setSettingsOpen,
      pinnedModel,
      setPinnedModel,
      promptInput,
      setPromptInput,
      handleSendPrompt,
    },
  };
}
export type LocalCockpitState = Extract<ReturnType<typeof useLocalCockpit>, { ready: true }>;
