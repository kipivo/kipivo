import { useRunCommands } from "./use-run-commands";
import { useRunReview } from "./use-run-review";
import { openTerminal, WorkspaceTerminal } from "./workspace-terminal";
import { useWorkspaceEvents } from "../../hooks/use-workspace-events";
import {
  ONBOARDING_STORAGE_KEY,
  isTauriRuntime,
  readStoredAccount,
  readOnboardingDone,
  desktopClient,
} from "../../adapters/desktop-session";
import { useBotActivity } from "../bot/use-bot-activity";
import { BotWorkbench } from "../bot/bot-workbench";
import { DesktopApproval } from "./desktop-approval";
import { BotQuickMenu, type BotDestination } from "../bot/bot-quick-access";
import { BotPlanInbox } from "../bot/bot-plan-inbox";
import { BotPane } from "../bot/bot-pane";
import { useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import { createAuthClient } from "@kipivo/auth/client";
import { KipivoClient } from "@kipivo/client";
import { createApprovalInbox } from "@kipivo/features/approvals";
import {
  closePane,
  createCockpitState,
  selectTab,
  splitPane,
  type CockpitState,
} from "@kipivo/features/cockpit";
import {
  CheckpointTimelinePane,
  CockpitLayoutView,
  DiffReviewPane,
  GoalsMemoryPane,
  type GoalSummaryItem,
  type MemorySummaryItem,
} from "@kipivo/features/cockpit/web";

import type {
  Checkpoint,
  ModelSelectionMode,
  Project,
  Run,
  Workspace,
} from "@kipivo/protocol/domain";
import { Badge, Button, ChatComposer, Select } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  DesktopOnboardingGate,
  type CoreHealthSnapshot,
  type DesktopAuthAccount,
} from "../onboarding/onboarding-gate";
import { SettingsDrawer } from "../settings/settings-drawer";
import { appendBoundedPty, MAX_MESSAGES_PER_RUN, type ToolCallCard } from "@kipivo/features/stream";
import {
  readPersistedWorkspaceSeq,
  writePersistedWorkspaceSeq,
} from "../../adapters/workspace-seq-storage";
import { canSteerRun, composerModels, resolveProject } from "../../lib/task-target";
export function LocalCockpit({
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
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [goals, setGoals] = useState<GoalSummaryItem[]>([]);
  const [memory, setMemory] = useState<MemorySummaryItem[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(initialProjectId);
  const taskProject = resolveProject(projects, activeWorkspaceId, projectId);
  const [profiles, setProfiles] = useState<Awaited<
    ReturnType<KipivoClient["rpc"]["providers"]["list"]>
  > | null>(null);
  const models = useMemo(() => profiles && composerModels(profiles), [profiles]);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string>("run_active");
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
  const syncId = useRef(0);
  const syncWorkspace = useRef(selected);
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
  const [inbox, setInbox] = useState(() => createApprovalInbox());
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

  const userId = account?.user.id;
  const client = useMemo(() => desktopClient(userId), [userId]);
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
      if (request !== syncId.current) return;
      const [projList, runList, cpList, goalList, memList, approvals] = await Promise.all([
        client.rpc.projects.list({ workspaceId: wsId }),
        client.rpc.runs.list({ workspaceId: wsId }),
        client.rpc.checkpoints.list({ workspaceId: wsId }),
        client.rpc.goals.list({ workspaceId: wsId }),
        client.rpc.memory.list({ workspaceId: wsId }),
        client.rpc.approvals.list({ workspaceId: wsId }),
      ]);
      if (request !== syncId.current) return;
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
    [client],
  );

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
      if (target) {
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
    return (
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
    );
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
    syncWorkspace.current = workspaceId;
    setActiveWorkspaceId(workspaceId);
    if (!runId) setActiveRunId("run_active");
    setProjects([]);
    setRuns([]);
    setGoals([]);
    setMemory([]);
    setCheckpoints([]);
    setInbox(createApprovalInbox());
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

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5">
        <div className="flex items-center gap-3">
          <strong className="text-sm font-semibold">{t("cockpit.title")}</strong>
          <nav className="flex gap-1">
            <Button
              size="sm"
              aria-pressed={deskOpen}
              variant={deskOpen ? "primary" : "ghost"}
              onClick={() => {
                selectWorkspace();
                setDeskOpen(true);
                setSettingsOpen(false);
              }}
            >
              {t("desk.nav")}
              {connected &&
                activity.data &&
                (activity.brief.attention.length + activity.projects.length > 0 ||
                  activity.brief.working.length > 0) && (
                  <span className="ml-1.5 text-xs tabular-nums" role="status">
                    {t("desk.pulse", {
                      active: activity.brief.working.length,
                      count: activity.brief.attention.length + activity.projects.length,
                    })}
                  </span>
                )}
            </Button>
            {connected && (
              <>
                <Button
                  size="sm"
                  aria-pressed={showingBots}
                  variant={showingBots ? "primary" : "ghost"}
                  onClick={() => {
                    selectWorkspace();
                    setBotsOpen(true);
                  }}
                >
                  {t("bot.title")}
                </Button>
                <Button
                  size="sm"
                  aria-pressed={!showingBots && !deskOpen}
                  variant={showingBots || deskOpen ? "ghost" : "primary"}
                  onClick={() => {
                    if (!selected) {
                      if (workspaces[0]) selectWorkspace(workspaces[0].id);
                      else setOnboardingDone(false);
                    }
                  }}
                >
                  {t("bot.workbench")}
                </Button>
              </>
            )}
          </nav>
          <Badge tone={connected ? "success" : "neutral"} dot live={connected}>
            {connected ? t("cockpit.connected") : t("cockpit.previewMode")}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {connected && (
            <BotQuickMenu
              rpc={client.rpc}
              signedIn={() => readStoredAccount()?.user.id === account.user.id}
              onOpen={(link) => {
                setSettingsOpen(false);
                setBotsOpen(true);
                openDestination(link);
              }}
            />
          )}
          {connected && (
            <BotPlanInbox
              rpc={client.rpc}
              expiresAt={account.expiresAt}
              onOpen={(link) => {
                setBotsOpen(true);
                setSettingsOpen(false);
                openDestination(link);
              }}
            />
          )}
          <LanguageSelect />
          {!showingBots && !deskOpen && (
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSearch();
              }}
              placeholder={t("cockpit.search")}
              className="w-48 rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          )}
          <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)}>
            {t("cockpit.settings")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOnboardingDone(false)}>
            {t("cockpit.setup")}
          </Button>
          <Badge tone="neutral">{account.user.name}</Badge>
          <Button size="sm" variant="secondary" onClick={() => void handleSignOut()}>
            {t("common.signOut")}
          </Button>
        </div>
      </header>

      {(statusBanner || searchSummary) && (
        <div className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-1.5 text-xs text-primary">
          <span className="break-all">{statusBanner ?? searchSummary}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setStatusBanner(null);
              setSearchSummary(null);
            }}
          >
            {t("cockpit.dismiss")}
          </Button>
        </div>
      )}

      {!deskOpen && otherApprovals.length > 0 && (
        <div className="flex max-h-[40vh] shrink-0 flex-col gap-2 overflow-auto px-4 pt-2">
          {otherApprovals.map((apr) => (
            <DesktopApproval
              rpc={client.rpc}
              key={apr.id}
              onRefresh={() => syncWorkspaceState(apr.workspaceId)}
              allowAlways={selected ? undefined : false}
              approval={apr}
              onRespond={handleApprovalRespond}
            />
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-2.5 p-2.5">
        {!showingBots && !deskOpen && (
          <aside className="flex w-56 shrink-0 flex-col gap-2 overflow-auto rounded-lg border border-border bg-card p-3">
            <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t("cockpit.hosts")}
            </span>
            <Badge tone="info" dot>
              {t("cockpit.thisComputer")}
            </Badge>
            {workspaces.length === 0 ? (
              <span className="text-xs text-muted-foreground">{t("cockpit.noWorkspace")}</span>
            ) : (
              workspaces.map((ws) => (
                <Button
                  key={ws.id}
                  size="sm"
                  variant={ws.id === activeWorkspaceId ? "primary" : "ghost"}
                  className="justify-start"
                  onClick={() => {
                    if (ws.id !== activeWorkspaceId) selectWorkspace(ws.id);
                  }}
                >
                  {ws.name}
                </Button>
              ))
            )}

            {runs.length > 0 && (
              <div className="mt-3 border-t border-border pt-2">
                <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {t("cockpit.runs", { count: runs.length })}
                </span>
                <div className="mt-1.5 flex flex-col gap-1">
                  {runs
                    .slice(-8)
                    .reverse()
                    .map((r) => (
                      <Button
                        key={r.id}
                        size="sm"
                        variant={r.id === activeRunId ? "primary" : "ghost"}
                        className="justify-between font-mono text-[11px]"
                        onClick={() => {
                          setBotsOpen(false);
                          setActiveRunId(r.id);
                        }}
                      >
                        <span className="truncate">{r.id.slice(0, 12)}</span>
                        <span className="opacity-75">{t(`status.${r.status}`)}</span>
                      </Button>
                    ))}
                </div>
              </div>
            )}

            <div hidden={inspectingBotRun} className="mt-3 border-t border-border pt-2">
              <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                {t("cockpit.quick")}
              </span>
              <div className="mt-1.5 flex flex-col gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="justify-start"
                  onClick={() =>
                    setCockpit((s) =>
                      splitPane(s, s.focusedPaneId, "vertical", `pane_cp_${Date.now()}`, {
                        id: `tab_cp_${Date.now()}`,
                        kind: "checkpoints",
                        resourceId: activeRunId,
                      }),
                    )
                  }
                >
                  {t("cockpit.checkpoints")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="justify-start"
                  onClick={() => void splitTerminal(cockpit.focusedPaneId, "vertical")}
                >
                  {t("cockpit.splitPty")}
                </Button>
              </div>
            </div>
          </aside>
        )}

        <section className="flex min-h-0 min-w-0 flex-1">
          {deskOpen ? (
            <BotWorkbench
              activity={activity}
              rpc={client.rpc}
              userId={account.user.id}
              onSettings={() => setSettingsOpen(true)}
              onOpen={(link) => {
                setBotsOpen(true);
                openDestination(link);
              }}
              onRun={(ws, run) => {
                setDeskOpen(false);
                activateBot(ws, run);
              }}
              onChat={openChat}
              onReconnect={() => void refreshLocalCore()}
              onBots={() => {
                selectWorkspace();
                setBotsOpen(true);
              }}
            />
          ) : showingBots ? (
            <BotPane
              toolCardsByRun={toolCardsByRun}
              key={JSON.stringify([account.user.id, destination?.id])}
              destination={destination}
              userId={account.user.id}
              onActivate={activateBot}
              rpc={client.rpc}
              runs={runs}
              approvals={inbox.pending}
              onRespond={handleApprovalRespond}
              onSteer={async (run, message, mode) => {
                if (!connected || run.workspaceId !== activeWorkspaceId || !canSteerRun(run))
                  return false;
                const result = await client.sendCommand({
                  workspaceId: run.workspaceId,
                  expectedVersion: run.version,
                  body: { type: "run.steer", runId: run.id, message, mode },
                });
                return result.ok && result.data.directiveReceived === true;
              }}
              onCancelRun={handleCancelRun}
              onVisibleRuns={setInlineRunIds}
              onRefresh={() => {
                if (activeWorkspaceId) refreshAfterCommand(activeWorkspaceId);
              }}
              profiles={profiles ?? []}
              onSettings={() => setSettingsOpen(true)}
              onRun={(runId) => {
                setBotsOpen(false);
                setActiveRunId(runId);
                if (activeWorkspaceId) refreshAfterCommand(activeWorkspaceId);
              }}
            />
          ) : (
            <CockpitLayoutView
              node={cockpit.root}
              focusedPaneId={cockpit.focusedPaneId}
              onSelectTab={(paneId, tabId) => setCockpit((s) => selectTab(s, paneId, tabId))}
              onSplitPane={(paneId, dir) => void splitTerminal(paneId, dir)}
              onClosePane={(paneId) => setCockpit((s) => closePane(s, paneId))}
              renderTabContent={(tab) => {
                if (tab.kind === "pty") {
                  if (!taskProject || !connected) return <p>{t("cockpit.terminalUnavailable")}</p>;
                  return (
                    <WorkspaceTerminal
                      key={JSON.stringify([taskProject.id, tab.id, terminalEpoch])}
                      project={taskProject}
                      client={client}
                      preferred={tab.resourceId}
                      screens={ptyScreensById}
                      snapshot={setPtySnapshot}
                    />
                  );
                }
                if (tab.kind === "diff") {
                  const run = runs.find((r) => r.id === activeRunId);
                  const ready =
                    !!review?.digest && review.runId === activeRunId && run?.status === "succeeded";
                  const checkStatus =
                    review?.digest && run?.lastCheck?.digest === review.digest
                      ? run.lastCheck.status
                      : undefined;
                  return (
                    <div className="flex h-full min-h-0 flex-col">
                      <div className="flex items-center gap-2 p-2 text-xs">
                        <Button
                          size="sm"
                          disabled={!ready || checkStatus === "running"}
                          onClick={() => void reviewAction()}
                        >
                          {t("cockpit.checks")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={
                            !ready ||
                            !review?.diff ||
                            (checkStatus !== "passed" && checkStatus !== "unconfigured")
                          }
                          onClick={() => void reviewAction("squash")}
                        >
                          {t("cockpit.merge")}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            if (activeWorkspaceId) void syncWorkspaceState(activeWorkspaceId);
                          }}
                        >
                          {t("common.refresh")}
                        </Button>
                        <span>
                          {!run
                            ? t("cockpit.selectRun")
                            : reviewFailed
                              ? t("cockpit.reviewError")
                              : review?.source === "unavailable"
                                ? t("cockpit.unavailable")
                                : !review
                                  ? t("cockpit.loading")
                                  : checkStatus
                                    ? t(`status.${checkStatus}`)
                                    : t("cockpit.unchecked")}
                        </span>
                      </div>
                      <DiffReviewPane
                        key={activeRunId}
                        canSteer={steerEnabled}
                        files={parsedDiff}
                        comments={reviewComments}
                        onSubmitComment={(sub) => void handleSubmitReviewComment(sub)}
                        onResolveComment={(c) => void handleResolveReviewComment(c)}
                      />
                    </div>
                  );
                }
                if (tab.kind === "checkpoints") {
                  return (
                    <CheckpointTimelinePane
                      checkpoints={checkpoints}
                      onFork={(cp) => void handleCheckpointFork(cp)}
                      onRestore={(cp) => void handleCheckpointRestore(cp)}
                      onMerge={(strategy) => void reviewAction(strategy)}
                    />
                  );
                }
                if (tab.kind === "goals") {
                  return (
                    <GoalsMemoryPane
                      goals={goals}
                      memory={memory}
                      onCreateGoal={(title) => void handleCreateGoal(title)}
                      onResolveMemoryConflict={(k, v) => void handleResolveMemoryConflict(k, v)}
                    />
                  );
                }
                const activeMessages = messagesByRun[activeRunId] ?? [t("cockpit.ready")];
                const activeToolCards = toolCardsByRun[activeRunId] ?? [];
                return (
                  <div className="flex h-full flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-1.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-muted-foreground">{activeRunId}</span>
                        {activeRun?.resolvedModelId && (
                          <Badge tone="info">
                            {activeRun.resolvedProvider ?? "model"}/{activeRun.resolvedModelId}
                          </Badge>
                        )}
                        {activeRun && (
                          <Badge tone="neutral">{t(`status.${activeRun.status}`)}</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-muted-foreground">
                          {t("cockpit.modelMode")}
                        </span>
                        {(["pinned", "fallback", "auto"] as const).map((m) => (
                          <Button
                            key={m}
                            size="sm"
                            variant={modelSelectionMode === m ? "primary" : "ghost"}
                            onClick={() => setModelSelectionMode(m)}
                          >
                            {t(`cockpit.${m}`)}
                          </Button>
                        ))}
                        {activeRun &&
                          ["queued", "dispatching", "running", "awaiting_approval"].includes(
                            activeRun.status,
                          ) && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => void handleCancelRun(activeRun)}
                            >
                              {t("common.cancel")}
                            </Button>
                          )}
                      </div>
                    </div>
                    <div className="flex flex-1 flex-col gap-2 overflow-auto text-sm text-muted-foreground">
                      {activeMessages.map((line, i) => (
                        <div
                          key={i}
                          className="rounded-md border border-border bg-muted/20 px-3 py-2"
                        >
                          {line}
                        </div>
                      ))}
                      {activeRun?.summary && <div>{activeRun.summary}</div>}
                      {activeToolCards.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          {activeToolCards.map((card) => (
                            <details
                              key={card.id}
                              className="rounded-md border border-border bg-card px-3 py-1.5 text-xs"
                            >
                              <summary className="flex cursor-pointer items-center justify-between font-mono">
                                <span>
                                  {t("cockpit.tool")} {card.toolName}
                                </span>
                                <Badge
                                  tone={
                                    card.status === "done"
                                      ? "success"
                                      : card.status === "error"
                                        ? "danger"
                                        : "info"
                                  }
                                >
                                  {t(`status.${card.status}`)}
                                </Badge>
                              </summary>
                              <code className="mt-1.5 block break-all text-[11px] text-muted-foreground">
                                {card.argsPreview}
                              </code>
                            </details>
                          ))}
                        </div>
                      )}
                    </div>
                    {steerEnabled && (
                      <fieldset
                        disabled={steerPending}
                        className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-1.5"
                      >
                        <input
                          type="text"
                          value={steerInput}
                          onChange={(e) => {
                            const value = e.target.value;
                            editSteer(value);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing)
                              void handleLiveSteer("queue");
                          }}
                          placeholder={t("cockpit.steerPrompt", { run: activeRunId })}
                          className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleLiveSteer("queue")}
                        >
                          {t("cockpit.queue")}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void handleLiveSteer("interrupt")}
                        >
                          {t("cockpit.interrupt")}
                        </Button>
                      </fieldset>
                    )}
                    {connected && !inspectingBotRun && (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {projects.length > 0 ? (
                          <Select
                            aria-label={t("cockpit.project")}
                            className="min-w-0 max-w-full"
                            size="sm"
                            value={taskProject?.id ?? null}
                            placeholder={t("cockpit.chooseProject")}
                            options={projects.map((p) => ({
                              value: p.id,
                              label: p.name,
                              description: p.rootPath,
                            }))}
                            onChange={setProjectId}
                          />
                        ) : (
                          <button
                            type="button"
                            className="text-primary underline"
                            onClick={() => setOnboardingDone(false)}
                          >
                            {t("cockpit.addProject")}
                          </button>
                        )}
                        {(modelsFailed || models?.length === 0) && (
                          <button
                            type="button"
                            className="text-primary underline"
                            onClick={() => setSettingsOpen(true)}
                          >
                            {t(modelsFailed ? "cockpit.modelsError" : "cockpit.addKey")}
                          </button>
                        )}
                      </div>
                    )}
                    {!inspectingBotRun && (
                      <ChatComposer
                        tray={false}
                        tools={null}
                        model={
                          isTauriRuntime() && modelSelectionMode !== "auto"
                            ? pinnedModel
                            : undefined
                        }
                        onModelChange={(item) => setPinnedModel(item.id)}
                        models={
                          isTauriRuntime()
                            ? modelSelectionMode === "auto"
                              ? []
                              : (models ?? [])
                            : undefined
                        }
                        sendDisabled={
                          isTauriRuntime() && (!connected || !taskProject || !models?.length)
                        }
                        value={promptInput}
                        onValueChange={setPromptInput}
                        placeholder={t("cockpit.prompt")}
                        onSend={handleSendPrompt}
                      />
                    )}
                  </div>
                );
              }}
            />
          )}
        </section>
      </div>

      <SettingsDrawer
        userId={account.user.id}
        open={settingsOpen}
        isTauri={isTauriRuntime()}
        connected={connected}
        hostId={health?.hostId ?? "host-local-desktop"}
        key={account.user.id}
        apiBaseUrl={account.apiBaseUrl}
        accessToken={account.accessToken}
        client={client}
        onClose={() => setSettingsOpen(false)}
        onStatusMessage={(msg) => setStatusBanner(msg)}
      />
    </div>
  );
}
