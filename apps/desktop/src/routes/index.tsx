import { createTaskDispatcher } from "../lib/task-dispatch";
import { allowedEndpoint, allowLocal } from "../lib/auth-endpoint";
import { useBotActivity } from "../components/use-bot-activity";
import { BotFloatChat } from "../components/bot-workbench-chat";
import { BotWorkbench } from "../components/bot-workbench";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { DesktopApproval } from "../components/desktop-approval";
import { BotQuickMenu, type BotDestination } from "../components/bot-quick-access";
import { BotPlanInbox } from "../components/bot-plan-inbox";
import { BotPane } from "../components/bot-pane";
import { getClientLocale, useLocale, useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import { sessionValid, refreshLocalSession } from "@kipivo/client";
import { createAuthClient } from "@kipivo/auth/client";
import { createTauriBridgeFetch, KipivoClient, type TauriBridgeInvoke } from "@kipivo/client";
import { applyApprovalEvent, createApprovalInbox } from "@kipivo/features/approvals";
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
  PtyTerminalPane,
  type DiffReviewCommentSubmission,
  type GoalSummaryItem,
  type MemorySummaryItem,
} from "@kipivo/features/cockpit/web";
import { parseUnifiedDiff } from "@kipivo/features/diff";
import type {
  Approval,
  Checkpoint,
  MergeStrategy,
  ModelSelectionMode,
  Project,
  PtyOwner,
  PtySignal,
  ReviewComment,
  Run,
  Workspace,
} from "@kipivo/protocol/domain";
import { Badge, Button, ChatComposer, Select } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  DesktopOnboardingGate,
  type CoreHealthSnapshot,
  type DesktopAuthAccount,
} from "../components/onboarding-gate";
import { SettingsDrawer } from "../components/settings-drawer";
import {
  appendBoundedPty,
  createStreamBatcher,
  MAX_MESSAGES_PER_RUN,
  MAX_TOOL_CARDS_PER_RUN,
  readPersistedWorkspaceSeq,
  resolveChunkPtyId,
  resolveChunkRunId,
  writePersistedWorkspaceSeq,
  type ToolCallCard,
} from "../lib/stream-store";
import { canSteerRun, composerModels, resolveModel, resolveProject } from "../lib/task-target";

export const Route = createFileRoute("/")({
  component: DesktopCockpitPage,
});

const AUTH_STORAGE_KEY = "kipivo.desktop.auth.v2";
const ONBOARDING_STORAGE_KEY = "kipivo.desktop.onboarded.v1";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function readStoredAccount(): (DesktopAuthAccount & { nativeToken?: boolean }) | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DesktopAuthAccount & { nativeToken?: boolean };
    if (!parsed?.user?.id || !parsed.expiresAt) return null;
    if (!sessionValid(parsed.expiresAt) || !allowedEndpoint(parsed.apiBaseUrl, allowLocal)) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function readOnboardingDone(userId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(`${ONBOARDING_STORAGE_KEY}:${userId}`) === "true";
  } catch {
    return false;
  }
}

function desktopClient(userId?: string) {
  const bridgeInvoke: TauriBridgeInvoke = (command, args) => invoke(command, { ...args, userId });
  const fetchImpl = isTauriRuntime() ? createTauriBridgeFetch(bridgeInvoke) : globalThis.fetch;
  return new KipivoClient({
    fetchImpl: (input, init) => {
      if (!userId || readStoredAccount()?.user.id !== userId)
        throw new Error("Sign in to access this workspace");
      return fetchImpl(input, init);
    },
    clientKind: "local",
    clientName: "kipivo-desktop",
    clientVersion: "0.0.1-canary.0",
    deviceId: "host-local-desktop",
  });
}
function DesktopCockpitPage() {
  const { setLocale } = useLocale();
  const [floating, setFloating] = useState<boolean>();
  useEffect(() => {
    // The packaged desktop ships one pre-rendered entry point for all languages.
    function update() {
      void setLocale(getClientLocale());
    }
    update();
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, [setLocale]);
  useEffect(() => {
    setFloating(isTauriRuntime() && getCurrentWindow().label === "bot-float");
  }, []);
  if (floating === undefined) return null;
  return floating ? <FloatingPage /> : <MainCockpitPage />;
}
function FloatingPage() {
  const [userId, setUserId] = useState(() => readStoredAccount()?.user.id);
  const client = useMemo(() => desktopClient(userId), [userId]);
  useEffect(() => {
    const check = () => {
      if (readStoredAccount()?.user.id !== userId) setUserId(undefined);
    };
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    const interval = setInterval(check, 1000);
    return () => {
      window.removeEventListener("storage", check);
      window.removeEventListener("focus", check);
      clearInterval(interval);
    };
  }, [userId]);
  return userId ? <BotFloatChat key={userId} rpc={client.rpc} userId={userId} /> : null;
}
function MainCockpitPage() {
  const [deskOpen, setDeskOpen] = useState(false);
  const t = useTranslations();
  const [authHydrated, setAuthHydrated] = useState(false);
  const [destination, setDestination] = useState<BotDestination>();
  const [account, setAccount] = useState<DesktopAuthAccount | null>(null);
  const signOut = useCallback(() => {
    setDeskOpen(false);
    setSelected(undefined);
    setDestination(undefined);
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
    if (isTauriRuntime()) {
      void invoke("kipivo_select_account", { userId: null }).catch(() => {});
    }
    setAccount(null);
  }, []);
  useEffect(() => {
    let disposed = false;
    void (async () => {
      let stored = readStoredAccount();
      if (stored && isTauriRuntime()) {
        try {
          const userId = stored.user.id;
          const token = await invoke<string | null>("kipivo_select_account", { userId });
          if (token) stored.accessToken = token;
          else if (stored.nativeToken) stored = null;
        } catch {
          stored = null;
        }
      }
      if (!disposed) {
        if (!stored) signOut();
        else setAccount(stored);
        setAuthHydrated(true);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [signOut]);
  useEffect(() => {
    if (!account) return;
    let disposed = false;
    const checkExpiry = () => {
      if (!sessionValid(account.expiresAt)) signOut();
    };
    const deadline = setTimeout(
      checkExpiry,
      Math.max(0, Date.parse(account.expiresAt) - Date.now()),
    );
    window.addEventListener("focus", checkExpiry);
    const refresh = async () => {
      if (Date.now() - (account.verifiedAt ?? 0) < 86400000) return;
      const next = await refreshLocalSession(account, account.apiBaseUrl);
      if (disposed) return;
      if (!next || next.user.id !== account.user.id) {
        signOut();
        return;
      }
      if (next !== account) await saveAccount(next, true).catch(signOut);
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 3600000);
    return () => {
      disposed = true;
      clearTimeout(deadline);
      clearInterval(timer);
      window.removeEventListener("focus", checkExpiry);
    };
  }, [account, signOut]);
  async function saveAccount(next: DesktopAuthAccount, refreshing = false) {
    const updated = { ...next, verifiedAt: Date.now() };
    if (isTauriRuntime()) {
      const userId = updated.user.id;
      await invoke("kipivo_select_account", {
        userId,
        refreshing,
        expiresAtMs: Date.parse(updated.expiresAt),
        accessToken: updated.accessToken ?? null,
      });
      if (refreshing && readStoredAccount()?.user.id !== userId) return;
    }
    window.localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ ...updated, nativeToken: !!updated.accessToken, accessToken: undefined }),
    );
    setAccount(updated);
  }
  const [selected, setSelected] = useState<{ workspaceId: string; projectId?: string }>();
  if (!authHydrated) return <div>{t("cockpit.initializing")}</div>;
  return (
    <LocalCockpit
      key={JSON.stringify([account?.user.id, selected?.workspaceId])}
      selected={selected?.workspaceId}
      initialProjectId={selected?.projectId}
      destination={destination}
      deskOpen={deskOpen}
      setDeskOpen={setDeskOpen}
      openDestination={(link) => {
        setDeskOpen(false);
        setSelected(undefined);
        setDestination(link);
      }}
      selectWorkspace={(workspaceId, projectId) => {
        setDeskOpen(false);
        setDestination(undefined);
        setSelected(workspaceId ? { workspaceId, projectId } : undefined);
      }}
      account={account}
      onLogin={saveAccount}
      onLogout={signOut}
    />
  );
}

function LocalCockpit({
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
  const [subscriptionAttempt, setSubscriptionAttempt] = useState(0);
  const [connected, setConnected] = useState(false);
  const [health, setHealth] = useState<CoreHealthSnapshot | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [reviewComments, setReviewComments] = useState<ReviewComment[]>([]);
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
  const [activePtyId, setActivePtyId] = useState<string>("pty_active");
  const [ptyOwner, setPtyOwner] = useState<PtyOwner>("human");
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
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  const [steerPending, setSteerPending] = useState(false);
  const activeRun = runs.find((r) => r.id === activeRunId);
  const steerEnabled = connected && canSteerRun(activeRun);
  const steerInput = steerDrafts[activeRunId] ?? "";
  const [ptyScreensById, setPtyScreensById] = useState<Record<string, string>>({
    pty_active: "$ kipivod --max-concurrency 8\nPTY ready.\n",
  });
  const syncId = useRef(0);
  const syncWorkspace = useRef(selected);
  const appendRunMessage = useCallback((runId: string, line: string) => {
    setMessagesByRun((prev) => {
      const existing = prev[runId] ?? [];
      const next = [...existing, line].slice(-MAX_MESSAGES_PER_RUN);
      return { ...prev, [runId]: next };
    });
  }, []);

  const appendPtyOutput = useCallback((ptyId: string, delta: string) => {
    setPtyScreensById((prev) => ({
      ...prev,
      [ptyId]: appendBoundedPty(prev[ptyId] ?? "", delta),
    }));
  }, []);
  const [review, setReview] = useState<{
    runId: string;
    digest?: string;
    expectedHeadSha?: string;
    diff: string;
    source: string;
  } | null>(null);
  const liveDiffText = review?.runId === activeRunId ? review.diff : null;
  const [reviewFailed, setReviewFailed] = useState(false);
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
  const showStreamNotice = useEffectEvent(
    (key: "cockpit.interrupted" | "cockpit.reconnected" | "cockpit.mergeError") =>
      setStatusBanner(t(key)),
  );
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
  const dispatchTask = useMemo(() => createTaskDispatcher(client), [client]);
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

  const parsedDiff = useMemo(() => parseUnifiedDiff(liveDiffText ?? ""), [liveDiffText]);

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

  useEffect(() => {
    let stale = false;
    setReviewComments([]);
    setReview(null);
    setReviewFailed(false);
    if (!runs.some((r) => r.id === activeRunId)) return;
    void Promise.all([
      client.rpc.reviews.list({ runId: activeRunId }),
      client.rpc.runs.diff({ runId: activeRunId }),
    ])
      .then(([comments, diff]) => {
        if (stale) return;
        setReviewComments(comments);
        setReview(diff);
      })
      .catch(() => {
        if (!stale) setReviewFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [client, runs, activeRunId]);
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
  useEffect(() => {
    if (!isTauriRuntime() || !connected || !activeWorkspaceId) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const reconnect = () => {
      if (cancelled || retry) return;
      showStreamNotice("cockpit.interrupted");
      retry = setTimeout(() => setSubscriptionAttempt((n) => n + 1), 2000);
    };
    let unlisten: (() => void) | null = null;
    const batcher = createStreamBatcher(({ tokenDeltasByRun, ptyDeltasById }) => {
      if (cancelled) return;
      if (tokenDeltasByRun.size > 0) {
        setMessagesByRun((prev) => {
          const next = { ...prev };
          for (const [runId, delta] of tokenDeltasByRun) {
            const list = next[runId] ?? [];
            const last = list[list.length - 1];
            if (last?.startsWith("[agent] ")) {
              next[runId] = [...list.slice(0, -1), `${last}${delta}`];
            } else {
              next[runId] = [...list, `[agent] ${delta}`].slice(-MAX_MESSAGES_PER_RUN);
            }
          }
          return next;
        });
      }
      if (ptyDeltasById.size > 0) {
        setPtyScreensById((prev) => {
          const next = { ...prev };
          for (const [ptyId, data] of ptyDeltasById) {
            next[ptyId] = appendBoundedPty(next[ptyId] ?? "", data);
          }
          return next;
        });
      }
    }, 40);

    void (async () => {
      try {
        const resumeAfterSeq = Math.max(
          client.cursors.getCursor(activeWorkspaceId),
          readPersistedWorkspaceSeq(JSON.stringify([userId, activeWorkspaceId])),
        );
        client.cursors.reset(activeWorkspaceId, resumeAfterSeq);

        unlisten = await listen<{
          userId: string;
          frame: {
            workspaceId: string;
            eventName: string;
            dataJson: string;
          };
        }>("kipivo://sse-event", (event) => {
          if (event.payload.userId !== userId) return;
          if (cancelled || event.payload.frame.workspaceId !== activeWorkspaceId) return;
          try {
            const parsed = JSON.parse(event.payload.frame.dataJson) as Record<string, unknown>;
            if (event.payload.frame.eventName === "stream_closed") {
              reconnect();
              return;
            }
            if (event.payload.frame.eventName === "sync_ready") {
              if (subscriptionAttempt > 0) {
                showStreamNotice("cockpit.reconnected");
                void syncWorkspaceState(activeWorkspaceId);
              }
              const lastSeq = typeof parsed.lastSeq === "number" ? parsed.lastSeq : 0;
              if (lastSeq > client.cursors.getCursor(activeWorkspaceId)) {
                client.cursors.reset(activeWorkspaceId, lastSeq);
                writePersistedWorkspaceSeq(JSON.stringify([userId, activeWorkspaceId]), lastSeq);
              }
              return;
            }
            if (event.payload.frame.eventName === "workspace_event") {
              const seq = typeof parsed.workspaceSeq === "number" ? parsed.workspaceSeq : 0;
              if (
                parsed.workspaceId !== activeWorkspaceId ||
                seq <= client.cursors.getCursor(activeWorkspaceId)
              )
                return;
              if (client.cursors.hasGap(activeWorkspaceId, seq)) {
                void syncWorkspaceState(activeWorkspaceId);
                return;
              }
              if (seq > 0) {
                client.cursors.advance(activeWorkspaceId, [
                  parsed as Parameters<typeof client.cursors.advance>[1][number],
                ]);
                writePersistedWorkspaceSeq(
                  JSON.stringify([userId, activeWorkspaceId]),
                  client.cursors.getCursor(activeWorkspaceId),
                );
              }
              setInbox((prev) =>
                applyApprovalEvent(prev, parsed as Parameters<typeof applyApprovalEvent>[1]),
              );
              const kind = parsed.kind;
              if (kind === "merge.failed") showStreamNotice("cockpit.mergeError");
              if (
                parsed.entityType === "approval" ||
                parsed.entityType === "run" ||
                kind === "run.started" ||
                kind === "run.dispatched" ||
                kind === "run.running" ||
                kind === "run.completed" ||
                kind === "run.succeeded" ||
                kind === "run.failed" ||
                kind === "run.cancelled" ||
                kind === "run.model_resolved" ||
                kind === "checkpoint.created" ||
                kind === "review.comment.added"
              ) {
                void syncWorkspaceState(activeWorkspaceId);
              }
            } else if (event.payload.frame.eventName === "stream_chunk") {
              // Enforce strict workspace isolation on client side as defense-in-depth
              if (parsed.workspaceId !== activeWorkspaceId) {
                return;
              }
              const kind = parsed.kind;
              const payload = (parsed.payload ?? {}) as Record<string, unknown>;
              const targetRunId = resolveChunkRunId(parsed, "");
              if (!targetRunId && kind !== "pty.data") return;

              if (kind === "token.delta" && typeof payload.delta === "string") {
                batcher.pushToken(targetRunId, payload.delta);
              } else if (kind === "tool.call" && typeof payload.toolName === "string") {
                const callId = String(payload.toolCallId ?? `tc_${Date.now()}`);
                const toolName = payload.toolName;
                const argsPreview = JSON.stringify(payload.args ?? {}).slice(0, 120);
                setToolCardsByRun((prev) => {
                  const list = prev[targetRunId] ?? [];
                  return {
                    ...prev,
                    [targetRunId]: [
                      ...list.slice(-(MAX_TOOL_CARDS_PER_RUN - 1)),
                      { id: callId, toolName, status: "running", argsPreview },
                    ],
                  };
                });
              } else if (kind === "tool.result" && typeof payload.toolCallId === "string") {
                const callId = payload.toolCallId;
                const isErr = Boolean(payload.isError);
                setToolCardsByRun((prev) => {
                  const list = prev[targetRunId] ?? [];
                  return {
                    ...prev,
                    [targetRunId]: list.map((card) =>
                      card.id === callId ? { ...card, status: isErr ? "error" : "done" } : card,
                    ),
                  };
                });
              } else if (kind === "pty.data" && typeof payload.dataBase64 === "string") {
                try {
                  const decoded = atob(payload.dataBase64);
                  const targetPtyId = resolveChunkPtyId({ streamId: parsed.streamId, payload }, "");
                  if (targetPtyId) batcher.pushPty(targetPtyId, decoded);
                } catch {
                  // Ignore non-base64 chunk
                }
              }
            }
          } catch {
            // Ignore malformed SSE frame
          }
        });

        if (cancelled) {
          unlisten();
          return;
        }
        await invoke("kipivo_subscribe_events", {
          userId,
          workspaceId: activeWorkspaceId,
          afterSeq: resumeAfterSeq,
        });
      } catch {
        reconnect();
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(retry);
      batcher.dispose();
      unlisten?.();
      void invoke("kipivo_unsubscribe_events").catch(() => {});
    };
  }, [activeWorkspaceId, client, connected, syncWorkspaceState, subscriptionAttempt]);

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

  // A refresh failure must not turn an accepted command into a retryable submission.
  function refreshAfterCommand(workspaceId: string) {
    void syncWorkspaceState(workspaceId).catch(() => setStatusBanner(t("cockpit.refreshError")));
  }

  async function handleSendPrompt(message: string, { model }: { model: string }) {
    const mode = modelSelectionMode;
    if (!isTauriRuntime()) {
      appendRunMessage(activeRunId, `[${model} · ${mode}] ${message}`);
      return true;
    }
    if (!connected || !activeWorkspaceId || !taskProject) {
      setStatusBanner(t("cockpit.sendUnavailable"));
      return false;
    }

    const selection = resolveModel(mode, model, models ?? []);
    if (!selection) {
      setStatusBanner(t("cockpit.modelsError"));
      return false;
    }
    const modelLabel = selection.modelProfile ?? t("cockpit.auto");
    try {
      const runRes = await dispatchTask({
        workspaceId: activeWorkspaceId,
        projectId: taskProject.id,
        prompt: message,
        ...selection,
      });
      if (syncWorkspace.current !== activeWorkspaceId) return runRes.ok;
      if (!runRes.ok) {
        setStatusBanner(runRes.message);
        return false;
      }
      const runId = String(runRes.data.runId);
      setActiveRunId(runId);
      appendRunMessage(runId, `[${modelLabel} · ${mode}] ${message}`);
      setStatusBanner(t("cockpit.dispatched", { run: runId, model: modelLabel, mode }));
      refreshAfterCommand(activeWorkspaceId);
      return true;
    } catch {
      setStatusBanner(t("cockpit.sendError"));
      return false;
    }
  }

  async function handleCancelRun(run: Pick<Run, "id" | "version">) {
    if (!connected || !activeWorkspaceId) return;
    try {
      const res = await client.sendCommand({
        workspaceId: activeWorkspaceId,
        expectedVersion: run.version,
        body: { type: "run.cancel", runId: run.id, reason: "Cancelled by user in Desktop" },
      });
      if (res.ok) {
        appendRunMessage(run.id, t("cockpit.cancelLog"));
        setStatusBanner(t("cockpit.cancelRequested", { run: run.id }));
      } else {
        setStatusBanner(t("cockpit.cancelError", { message: res.message }));
      }
    } catch {
      setStatusBanner(t("cockpit.sendError"));
    } finally {
      refreshAfterCommand(activeWorkspaceId);
    }
  }

  async function handleLiveSteer(mode: "queue" | "interrupt") {
    const directive = steerInput.trim();
    if (!directive || !steerEnabled || !activeWorkspaceId || steerPending) return;
    setSteerPending(true);
    try {
      const result = await client.sendCommand({
        workspaceId: activeWorkspaceId,
        expectedVersion: activeRun?.version,
        body: { type: "run.steer", runId: activeRunId, message: directive, mode },
      });
      if (!result.ok) {
        setStatusBanner(result.message);
        return;
      }
      if (result.data.directiveReceived !== true) {
        setStatusBanner(t("preview.unconfirmed"));
        return;
      }
      setSteerDrafts((prev) => ({ ...prev, [activeRunId]: "" }));
      appendRunMessage(activeRunId, `[steer:${mode}] ${directive}`);
      setStatusBanner(t("cockpit.steer", { mode, run: activeRunId }));
    } catch {
      setStatusBanner(t("cockpit.steerError"));
    } finally {
      setSteerPending(false);
    }
  }

  async function handleApprovalRespond(
    approval: Approval,
    decision: "allow" | "deny",
    always?: boolean,
  ) {
    if (!connected || !activeWorkspaceId || approval.workspaceId !== activeWorkspaceId)
      throw new Error("Approval workspace changed");
    if (!(Date.now() < Date.parse(approval.expiresAt))) {
      refreshAfterCommand(activeWorkspaceId);
      throw new Error("Approval expired");
    }
    const result = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: approval.version,
      body: {
        type: "approval.respond",
        approvalId: approval.id,
        decision,
        digest: approval.digest,
        scopeGrant: selected && always ? "run" : "once",
      },
    });
    refreshAfterCommand(activeWorkspaceId);
    if (!result.ok) throw new Error(result.code);
  }

  async function handleSubmitReviewComment(submission: DiffReviewCommentSubmission) {
    if (!connected || !activeWorkspaceId) {
      const localComment: ReviewComment = {
        id: `rev_local_${Date.now()}`,
        workspaceId: activeWorkspaceId ?? "ws_preview",
        runId: activeRunId,
        file: submission.file,
        lineStart: submission.lineStart,
        lineEnd: submission.lineEnd,
        hunkHash: submission.hunkHash,
        body: submission.body,
        status: "open",
        authorDeviceId: "host-local-desktop",
        createdAt: new Date().toISOString(),
        version: 1,
      };
      setReviewComments((prev) => [...prev, localComment]);
      if (submission.steerRun) {
        appendRunMessage(
          activeRunId,
          `[Review Steer ${submission.file}:L${submission.lineStart}] ${submission.body}`,
        );
      }
      return;
    }

    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: {
        type: "review.comment.add",
        runId: activeRunId,
        file: submission.file,
        lineStart: submission.lineStart,
        lineEnd: submission.lineEnd,
        hunkHash: submission.hunkHash,
        body: submission.body,
        steerRun: submission.steerRun,
        steerMode: "queue",
      },
    });
    if (res.ok) {
      setStatusBanner(
        res.data.steered ? t("cockpit.steered", { run: activeRunId }) : t("cockpit.saved"),
      );
      await syncWorkspaceState(activeWorkspaceId);
    }
  }

  async function handleResolveReviewComment(comment: ReviewComment) {
    if (!connected || !activeWorkspaceId) {
      setReviewComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, status: "resolved" } : c)),
      );
      return;
    }
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: comment.version,
      body: { type: "review.comment.resolve", commentId: comment.id },
    });
    await syncWorkspaceState(activeWorkspaceId);
  }

  async function handlePtyCommand(ptyId: string, cmd: string) {
    appendPtyOutput(ptyId, `$ ${cmd}`);
    if (!connected || !activeWorkspaceId) return;
    const encoded = btoa(cmd);
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "pty.write", ptyId, dataBase64: encoded },
    });
  }

  async function handlePtySignal(ptyId: string, signal: PtySignal) {
    appendPtyOutput(ptyId, `^C (${signal})\n`);
    if (!connected || !activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "pty.signal", ptyId, signal },
    });
  }

  async function handleRefreshPtySnapshot(ptyId: string) {
    if (!connected) return;
    const snap = await client.rpc.pty.snapshot({ ptyId });
    if (snap) {
      setPtyScreensById((prev) => ({
        ...prev,
        [ptyId]: appendBoundedPty("", snap.screenText),
      }));
    }
  }

  async function handleCheckpointFork(cp: Checkpoint) {
    if (!connected || !activeWorkspaceId) {
      setStatusBanner(t("cockpit.forkPreview", { label: cp.label, sha: cp.commitSha.slice(0, 8) }));
      return;
    }
    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "run.fork", parentRunId: cp.runId, checkpointId: cp.id },
    });
    if (res.ok) {
      setStatusBanner(t("cockpit.forked", { run: String(res.data.runId), label: cp.label }));
      await syncWorkspaceState(activeWorkspaceId);
    }
  }

  async function handleCheckpointRestore(cp: Checkpoint) {
    if (!connected || !activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "checkpoint.restore", runId: cp.runId, checkpointId: cp.id },
    });
    setStatusBanner(t("cockpit.restored", { label: cp.label }));
  }

  async function reviewAction(strategy?: MergeStrategy) {
    if (
      !activeWorkspaceId ||
      !review?.digest ||
      !review.expectedHeadSha ||
      review.runId !== activeRunId
    )
      return;
    const { digest, expectedHeadSha, runId } = review;
    const result = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: strategy
        ? { type: "merge.execute", runId, strategy, digest, expectedHeadSha }
        : { type: "check.run", runId, digest },
    });
    setStatusBanner(
      result.ok
        ? strategy
          ? t("cockpit.mergeRequested")
          : t("cockpit.checksRequested")
        : result.message,
    );
    await syncWorkspaceState(activeWorkspaceId);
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
                  onClick={() => {
                    const nextPty = `pty_${Date.now().toString(36)}`;
                    setActivePtyId(nextPty);
                    setCockpit((s) =>
                      splitPane(s, s.focusedPaneId, "vertical", `pane_pty_${Date.now()}`, {
                        id: `tab_pty_${Date.now()}`,
                        kind: "pty",
                        title: `PTY (${nextPty.slice(-4)})`,
                        resourceId: nextPty,
                      }),
                    );
                  }}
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
              onSplitPane={(paneId, dir) =>
                setCockpit((s) =>
                  splitPane(s, paneId, dir, `pane_${Date.now()}`, {
                    id: `tab_${Date.now()}`,
                    kind: "pty",
                    resourceId: activePtyId,
                  }),
                )
              }
              onClosePane={(paneId) => setCockpit((s) => closePane(s, paneId))}
              renderTabContent={(tab) => {
                if (tab.kind === "pty") {
                  const targetPtyId = tab.resourceId || activePtyId;
                  return (
                    <PtyTerminalPane
                      ptyId={targetPtyId}
                      screenText={ptyScreensById[targetPtyId] ?? ""}
                      owner={ptyOwner}
                      onToggleOwner={setPtyOwner}
                      onSendCommand={(cmd) => void handlePtyCommand(targetPtyId, cmd)}
                      onSendSignal={(sig) => void handlePtySignal(targetPtyId, sig)}
                      onRefreshSnapshot={() => void handleRefreshPtySnapshot(targetPtyId)}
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
                            setSteerDrafts((prev) => ({ ...prev, [activeRunId]: value }));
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
