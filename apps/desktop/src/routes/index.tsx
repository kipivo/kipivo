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
  ApprovalBanner,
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
import { Badge, Button, ChatComposer } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

export const Route = createFileRoute("/")({
  component: DesktopCockpitPage,
});

const AUTH_STORAGE_KEY = "kipivo.desktop.auth.v1";
const ONBOARDING_STORAGE_KEY = "kipivo.desktop.onboarded.v1";

const SAMPLE_DIFF = [
  "diff --git a/src/runner.ts b/src/runner.ts",
  "--- a/src/runner.ts",
  "+++ b/src/runner.ts",
  "@@ -1,3 +1,4 @@",
  " export function startLocalRun() {",
  "-  return 'pending';",
  "+  return 'running-in-isolated-worktree';",
  "+  // verified by base_sha .kipivo.toml",
  " }",
].join("\n");

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function readStoredAccount(): DesktopAuthAccount | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DesktopAuthAccount;
    if (!parsed?.user?.id || !parsed.expiresAt) return null;
    if (Date.parse(parsed.expiresAt) <= Date.now()) {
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

function DesktopCockpitPage() {
  const [authHydrated, setAuthHydrated] = useState(false);
  const [account, setAccount] = useState<DesktopAuthAccount | null>(null);
  const [onboardingDone, setOnboardingDone] = useState(false);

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
  const [activeRunId, setActiveRunId] = useState<string>("run_active");
  const [activePtyId, setActivePtyId] = useState<string>("pty_active");
  const [ptyOwner, setPtyOwner] = useState<PtyOwner>("human");
  const [promptInput, setPromptInput] = useState("");
  const [modelSelectionMode, setModelSelectionMode] = useState<ModelSelectionMode>("pinned");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchSummary, setSearchSummary] = useState<string | null>(null);
  const [messagesByRun, setMessagesByRun] = useState<Record<string, string[]>>({
    run_active: ["Kipivo Core + pi harness ready. Dispatch tasks to isolated Git worktrees."],
  });
  const [toolCardsByRun, setToolCardsByRun] = useState<Record<string, ToolCallCard[]>>({});
  const [steerInput, setSteerInput] = useState("");
  const [ptyScreensById, setPtyScreensById] = useState<Record<string, string>>({
    pty_active: "$ kipivod --max-concurrency 8\nPTY ready.\n",
  });
  const activeRunIdRef = useRef(activeRunId);
  const activePtyIdRef = useRef(activePtyId);
  activeRunIdRef.current = activeRunId;
  activePtyIdRef.current = activePtyId;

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
  const [liveDiffText, setLiveDiffText] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [inbox, setInbox] = useState(() => createApprovalInbox());
  const [cockpit, setCockpit] = useState<CockpitState>(() => {
    const base = createCockpitState([
      { id: "tab_chat", kind: "chat", title: "Agent Chat", resourceId: "run_active" },
      { id: "tab_pty", kind: "pty", title: "Persistent PTY", resourceId: "pty_active" },
      { id: "tab_goals", kind: "goals", title: "Goals & Memory", resourceId: "ws_goals" },
    ]);
    return splitPane(base, "pane_root", "horizontal", "pane_diff", {
      id: "tab_diff",
      kind: "diff",
      title: "Worktree Diff",
      resourceId: "run_active",
    });
  });

  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);

  const client = useMemo(() => {
    const bridgeInvoke: TauriBridgeInvoke = (command, args) => invoke(command, args);
    const fetchImpl = isTauriRuntime() ? createTauriBridgeFetch(bridgeInvoke) : globalThis.fetch;
    return new KipivoClient({
      fetchImpl,
      clientKind: "local",
      clientName: "kipivo-desktop",
      clientVersion: "0.0.1-canary.0",
      deviceId: "host-local-desktop",
    });
  }, []);

  const parsedDiff = useMemo(
    () =>
      parseUnifiedDiff(liveDiffText && liveDiffText.trim().length > 0 ? liveDiffText : SAMPLE_DIFF),
    [liveDiffText],
  );

  const syncWorkspaceState = useCallback(
    async (wsId: string) => {
      const persistedSeq = readPersistedWorkspaceSeq(wsId);
      if (client.cursors.getCursor(wsId) < persistedSeq) {
        client.cursors.reset(wsId, persistedSeq);
      }
      const [projList, runList, cpList, goalList, memList, events] = await Promise.all([
        client.rpc.projects.list({ workspaceId: wsId }),
        client.rpc.runs.list({ workspaceId: wsId }),
        client.rpc.checkpoints.list({ workspaceId: wsId }),
        client.rpc.goals.list({ workspaceId: wsId }),
        client.rpc.memory.list({ workspaceId: wsId }),
        client.catchUpWorkspace(wsId),
      ]);
      const latestSeq = client.cursors.getCursor(wsId);
      if (latestSeq > persistedSeq) {
        writePersistedWorkspaceSeq(wsId, latestSeq);
      }
      setProjects(projList);
      setRuns(runList);
      setCheckpoints(cpList);
      setGoals(goalList);
      setMemory(memList);
      setInbox((prev) => events.reduce((acc, ev) => applyApprovalEvent(acc, ev), prev));
      const latestRun = runList[runList.length - 1];
      if (latestRun) {
        setActiveRunId((prev) => (runList.some((r) => r.id === prev) ? prev : latestRun.id));
        const [revList, diffRes] = await Promise.all([
          client.rpc.reviews.list({ runId: latestRun.id }),
          client.rpc.runs.diff({ runId: latestRun.id }).catch(() => null),
        ]);
        setReviewComments(revList);
        if (diffRes && diffRes.diff.trim().length > 0) {
          setLiveDiffText(diffRes.diff);
        }
      }
    },
    [client],
  );

  const refreshLocalCore = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await client.connect();
      const healthSnap = await client.rpc.health();
      setHealth(healthSnap);
      setConnected(true);
      const list = await client.rpc.workspaces.list();
      setWorkspaces(list);
      if (list[0]) {
        setActiveWorkspaceId((prev) => prev ?? list[0]!.id);
        await syncWorkspaceState(list[0].id);
      }
    } catch {
      setConnected(false);
      setHealth(null);
    }
  }, [client, syncWorkspaceState]);

  // Hydrate persisted auth session + protected Tauri secret vault + verify cookie session on mount
  useEffect(() => {
    void (async () => {
      try {
        const stored = readStoredAccount();
        if (stored) {
          let token = stored.accessToken;
          if (!token && isTauriRuntime()) {
            token =
              (await invoke<string | null>("kipivo_secret_get", {
                key: "cloud.access_token",
              })) ?? undefined;
          }
          const hydrated: DesktopAuthAccount = {
            ...stored,
            ...(token ? { accessToken: token } : {}),
          };
          setAccount(hydrated);
          setOnboardingDone(readOnboardingDone(hydrated.user.id));
          setAuthHydrated(true);
          return;
        }

        const remoteSession = await authClient.getSession();
        if (remoteSession) {
          const hydrated: DesktopAuthAccount = {
            user: remoteSession.user,
            expiresAt: remoteSession.expiresAt,
          };
          window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(hydrated));
          setAccount(hydrated);
          setOnboardingDone(readOnboardingDone(hydrated.user.id));
        }
      } catch {
        // Cloud API may be offline; stay on auth gate.
      } finally {
        setAuthHydrated(true);
      }
    })();
  }, [authClient]);

  useEffect(() => {
    void refreshLocalCore();
  }, [refreshLocalCore]);

  // Wave 6.4: Live UDS SSE stream bridge with 40ms batching, per-run isolation,
  // bounded PTY ring buffers, persisted afterSeq cursor, and sequence gap recovery.
  useEffect(() => {
    if (!isTauriRuntime() || !connected || !activeWorkspaceId) return;
    let cancelled = false;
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
          readPersistedWorkspaceSeq(activeWorkspaceId),
        );
        client.cursors.reset(activeWorkspaceId, resumeAfterSeq);

        unlisten = await listen<{
          workspaceId: string;
          eventName: string;
          dataJson: string;
        }>("kipivo://sse-event", (event) => {
          if (cancelled || event.payload.workspaceId !== activeWorkspaceId) return;
          try {
            const parsed = JSON.parse(event.payload.dataJson) as Record<string, unknown>;
            if (event.payload.eventName === "sync_ready") {
              const lastSeq = typeof parsed.lastSeq === "number" ? parsed.lastSeq : 0;
              if (lastSeq > client.cursors.getCursor(activeWorkspaceId)) {
                client.cursors.reset(activeWorkspaceId, lastSeq);
                writePersistedWorkspaceSeq(activeWorkspaceId, lastSeq);
              }
              return;
            }
            if (event.payload.eventName === "workspace_event") {
              const seq = typeof parsed.workspaceSeq === "number" ? parsed.workspaceSeq : 0;
              if (seq > 0 && client.cursors.hasGap(activeWorkspaceId, seq)) {
                void syncWorkspaceState(activeWorkspaceId);
              }
              if (seq > 0) {
                client.cursors.advance(activeWorkspaceId, [
                  parsed as Parameters<typeof client.cursors.advance>[1][number],
                ]);
                writePersistedWorkspaceSeq(
                  activeWorkspaceId,
                  client.cursors.getCursor(activeWorkspaceId),
                );
              }
              setInbox((prev) =>
                applyApprovalEvent(prev, parsed as Parameters<typeof applyApprovalEvent>[1]),
              );
              const kind = parsed.kind;
              if (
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
            } else if (event.payload.eventName === "stream_chunk") {
              // Enforce strict workspace isolation on client side as defense-in-depth
              if (
                typeof parsed.workspaceId === "string" &&
                parsed.workspaceId !== activeWorkspaceId
              ) {
                return;
              }
              const kind = parsed.kind;
              const payload = (parsed.payload ?? {}) as Record<string, unknown>;
              const targetRunId = resolveChunkRunId(parsed, activeRunIdRef.current);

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
                  const targetPtyId = resolveChunkPtyId(
                    { streamId: parsed.streamId, payload },
                    activePtyIdRef.current,
                  );
                  batcher.pushPty(targetPtyId, decoded);
                } catch {
                  // Ignore non-base64 chunk
                }
              }
            }
          } catch {
            // Ignore malformed SSE frame
          }
        });

        await invoke("kipivo_subscribe_events", {
          workspaceId: activeWorkspaceId,
          afterSeq: resumeAfterSeq,
        });
      } catch {
        // Fallback to manual refresh if SSE stream unavailable
      }
    })();

    return () => {
      cancelled = true;
      batcher.dispose();
      unlisten?.();
      void invoke("kipivo_unsubscribe_events").catch(() => {});
    };
  }, [activeWorkspaceId, client, connected, syncWorkspaceState]);

  function handleAuthenticated(nextAccount: DesktopAuthAccount) {
    if (isTauriRuntime() && nextAccount.accessToken) {
      void invoke("kipivo_secret_set", {
        key: "cloud.access_token",
        value: nextAccount.accessToken,
      }).catch(() => {});
    }

    if (typeof window !== "undefined") {
      // Never write raw accessToken to localStorage when Tauri vault is active
      const persisted: DesktopAuthAccount = isTauriRuntime()
        ? { user: nextAccount.user, expiresAt: nextAccount.expiresAt }
        : nextAccount;
      window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(persisted));
    }

    setAccount(nextAccount);
    setOnboardingDone(readOnboardingDone(nextAccount.user.id));

    // Auto-register this Desktop host with Cloud Devices registry (best-effort)
    const hostFingerprint = `SHA256:${(health?.hostId ?? "desktop-host-local")
      .replace(/[^a-zA-Z0-9]/g, "")
      .padEnd(24, "0")
      .slice(0, 32)}`;
    const registerClient = createAuthClient({
      apiBaseUrl: "",
      getAccessToken: () => nextAccount.accessToken ?? null,
    });
    void registerClient
      .registerDevice({
        label: `Kipivo Desktop (${health?.hostId ?? "Local Host"})`,
        surface: "desktop",
        publicKeyFingerprint: hostFingerprint,
      })
      .catch(() => {});
  }

  function handleCompleteOnboarding(selectedWorkspaceId: string | null) {
    if (account && typeof window !== "undefined") {
      window.localStorage.setItem(`${ONBOARDING_STORAGE_KEY}:${account.user.id}`, "true");
    }
    if (selectedWorkspaceId) {
      setActiveWorkspaceId(selectedWorkspaceId);
      if (connected) {
        void syncWorkspaceState(selectedWorkspaceId);
      }
    }
    setOnboardingDone(true);
  }

  async function handleSignOut() {
    try {
      await authClient.signOut();
    } catch {
      // Clear local session regardless of cloud reachability
    }
    if (isTauriRuntime()) {
      await invoke("kipivo_secret_delete", { key: "cloud.access_token" }).catch(() => {});
    }
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
    }
    setAccount(null);
    setOnboardingDone(false);
    setStatusBanner(null);
  }

  // Wait briefly for client-side auth hydration so SSR never flashes the main Cockpit
  if (!authHydrated) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-sm text-muted-foreground">
        Initializing Kipivo Desktop...
      </div>
    );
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
        onAuthenticated={handleAuthenticated}
        onRefreshCore={refreshLocalCore}
        onWorkspaceCreated={async (created) => {
          setWorkspaces((prev) => [...prev, created]);
          setActiveWorkspaceId(created.id);
          if (connected) {
            await syncWorkspaceState(created.id);
          }
        }}
        onCompleteOnboarding={handleCompleteOnboarding}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  async function handleSearch() {
    if (!searchQuery.trim()) return;
    if (!connected || !activeWorkspaceId) {
      setSearchSummary(`Preview search "${searchQuery}" (connect Local Core for live FTS5).`);
      return;
    }
    const hits = await client.rpc.search.query({
      workspaceId: activeWorkspaceId,
      query: searchQuery,
      limit: 10,
    });
    setSearchSummary(`FTS5 found ${hits.length} match(es) for "${searchQuery}".`);
  }

  async function handleSendPrompt(message: string, model: string) {
    const mode = modelSelectionMode;
    setPromptInput("");
    if (!connected || !activeWorkspaceId || !projects[0]) {
      appendRunMessage(activeRunId, `[${model} · ${mode}] ${message}`);
      return;
    }
    const taskRes = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: {
        type: "task.create",
        projectId: projects[0].id,
        prompt: message,
        modelProfile: model,
        modelSelectionMode: mode,
      },
    });
    if (taskRes.ok) {
      const runRes = await client.sendCommand({
        workspaceId: activeWorkspaceId,
        body: {
          type: "run.start",
          taskId: String(taskRes.data.taskId),
          modelProfile: model,
          modelSelectionMode: mode,
        },
      });
      if (runRes.ok) {
        const runId = String(runRes.data.runId);
        setActiveRunId(runId);
        appendRunMessage(runId, `[${model} · ${mode}] ${message}`);
        setStatusBanner(`Dispatched Run ${runId} (${model} · ${mode}) to isolated worktree.`);
        await syncWorkspaceState(activeWorkspaceId);
        void client.rpc.runs
          .execute({ runId })
          .then((execRes) => {
            const resolvedTag = execRes.resolvedModelId
              ? ` · ${execRes.resolvedProvider ?? "model"}/${execRes.resolvedModelId}`
              : "";
            appendRunMessage(runId, `[run ${execRes.runId}${resolvedTag}] ${execRes.summary}`);
            void syncWorkspaceState(activeWorkspaceId);
          })
          .catch((err) => {
            setStatusBanner(
              `Run ${runId} stopped: ${err instanceof Error ? err.message : "execution paused"}`,
            );
            void syncWorkspaceState(activeWorkspaceId);
          });
      }
    }
  }

  async function handleCancelActiveRun() {
    if (!connected || !activeWorkspaceId || !activeRunId) return;
    const currentRun = runs.find((r) => r.id === activeRunId);
    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      ...(currentRun ? { expectedVersion: currentRun.version } : {}),
      body: { type: "run.cancel", runId: activeRunId, reason: "Cancelled by user in Desktop" },
    });
    if (res.ok) {
      appendRunMessage(activeRunId, "[system] Cancellation requested for active run.");
      setStatusBanner(`Cancellation requested for ${activeRunId}.`);
      await syncWorkspaceState(activeWorkspaceId);
    } else {
      setStatusBanner(`Cancel failed: ${res.message}`);
    }
  }

  async function handleLiveSteer(mode: "queue" | "interrupt") {
    const directive = steerInput.trim();
    if (!directive) return;
    setSteerInput("");
    appendRunMessage(activeRunId, `[steer:${mode}] ${directive}`);
    if (!connected || !activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "run.steer", runId: activeRunId, message: directive, mode },
    });
    setStatusBanner(`Sent live ${mode} steer directive to ${activeRunId}.`);
  }

  async function handleApprovalRespond(
    approval: Approval,
    decision: "allow" | "deny",
    always?: boolean,
  ) {
    if (!activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: approval.version,
      body: {
        type: "approval.respond",
        approvalId: approval.id,
        decision,
        digest: approval.digest,
        scopeGrant: always ? "run" : "once",
      },
    });
    await syncWorkspaceState(activeWorkspaceId);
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
        submission.steerRun
          ? `Inline review saved & steered into ${activeRunId}.`
          : "Inline review comment saved.",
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
      setStatusBanner(`Preview fork from checkpoint ${cp.label} (${cp.commitSha.slice(0, 8)}).`);
      return;
    }
    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "run.fork", parentRunId: cp.runId, checkpointId: cp.id },
    });
    if (res.ok) {
      setStatusBanner(`Forked child Run ${String(res.data.runId)} from ${cp.label}.`);
      await syncWorkspaceState(activeWorkspaceId);
    }
  }

  async function handleCheckpointRestore(cp: Checkpoint) {
    if (!connected || !activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "checkpoint.restore", runId: cp.runId, checkpointId: cp.id },
    });
    setStatusBanner(`Restored worktree to checkpoint ${cp.label}.`);
  }

  async function handleMerge(strategy: MergeStrategy) {
    if (!connected || !activeWorkspaceId) {
      setStatusBanner(`Preview merge requested (${strategy}).`);
      return;
    }
    const currentRun = runs.find((r) => r.id === activeRunId);
    if (!currentRun?.baseSha) {
      setStatusBanner("Active run has no baseSha recorded yet.");
      return;
    }
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: {
        type: "merge.execute",
        runId: currentRun.id,
        strategy,
        expectedHeadSha: currentRun.baseSha,
      },
    });
    setStatusBanner(`Dispatched ${strategy} merge for ${currentRun.id}.`);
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
      <header className="flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5">
        <div className="flex items-center gap-3">
          <strong className="text-sm font-semibold">Kipivo Cockpit</strong>
          <Badge tone={connected ? "success" : "neutral"} dot live={connected}>
            {connected ? "Local Core UDS Connected" : "Local SSR Preview"}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSearch();
            }}
            placeholder="FTS5 offline search..."
            className="w-48 rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)}>
            Settings & Pairing
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOnboardingDone(false)}>
            Setup Guide
          </Button>
          <Badge tone="neutral">{account.user.name}</Badge>
          <Button size="sm" variant="secondary" onClick={() => void handleSignOut()}>
            Sign Out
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
            Dismiss
          </Button>
        </div>
      )}

      {inbox.pending.length > 0 && (
        <div className="flex flex-col gap-2 px-4 pt-2">
          {inbox.pending.map((apr) => (
            <ApprovalBanner
              key={apr.id}
              approval={apr}
              onRespond={(a, d, always) => void handleApprovalRespond(a, d, always)}
            />
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-2.5 p-2.5">
        <aside className="flex w-56 shrink-0 flex-col gap-2 overflow-auto rounded-lg border border-border bg-card p-3">
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            Hosts & Workspaces
          </span>
          <Badge tone="info" dot>
            This Computer (Local Core)
          </Badge>
          {workspaces.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              Click Setup Guide above to create your first workspace.
            </span>
          ) : (
            workspaces.map((ws) => (
              <Button
                key={ws.id}
                size="sm"
                variant={ws.id === activeWorkspaceId ? "primary" : "ghost"}
                className="justify-start"
                onClick={() => {
                  setActiveWorkspaceId(ws.id);
                  void syncWorkspaceState(ws.id);
                }}
              >
                {ws.name}
              </Button>
            ))
          )}

          {runs.length > 0 && (
            <div className="mt-3 border-t border-border pt-2">
              <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                Runs ({runs.length})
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
                      onClick={() => setActiveRunId(r.id)}
                    >
                      <span className="truncate">{r.id.slice(0, 12)}</span>
                      <span className="opacity-75">{r.status}</span>
                    </Button>
                  ))}
              </div>
            </div>
          )}

          <div className="mt-3 border-t border-border pt-2">
            <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              Quick Panes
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
                      title: "Checkpoints & Merge",
                      resourceId: activeRunId,
                    }),
                  )
                }
              >
                + Checkpoints & Merge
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
                + Split Persistent PTY
              </Button>
            </div>
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1">
          <CockpitLayoutView
            node={cockpit.root}
            focusedPaneId={cockpit.focusedPaneId}
            onSelectTab={(paneId, tabId) => setCockpit((s) => selectTab(s, paneId, tabId))}
            onSplitPane={(paneId, dir) =>
              setCockpit((s) =>
                splitPane(s, paneId, dir, `pane_${Date.now()}`, {
                  id: `tab_${Date.now()}`,
                  kind: "pty",
                  title: "Terminal",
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
                return (
                  <DiffReviewPane
                    files={parsedDiff}
                    comments={reviewComments}
                    onSubmitComment={(sub) => void handleSubmitReviewComment(sub)}
                    onResolveComment={(c) => void handleResolveReviewComment(c)}
                  />
                );
              }
              if (tab.kind === "checkpoints") {
                return (
                  <CheckpointTimelinePane
                    checkpoints={checkpoints}
                    onFork={(cp) => void handleCheckpointFork(cp)}
                    onRestore={(cp) => void handleCheckpointRestore(cp)}
                    onMerge={(strategy) => void handleMerge(strategy)}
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
              const activeRun = runs.find((r) => r.id === activeRunId);
              const activeMessages = messagesByRun[activeRunId] ?? [
                "Kipivo Core + pi harness ready. Dispatch tasks to isolated Git worktrees.",
              ];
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
                      {activeRun && <Badge tone="neutral">{activeRun.status}</Badge>}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground">Model Mode:</span>
                      {(["pinned", "fallback", "auto"] as const).map((m) => (
                        <Button
                          key={m}
                          size="sm"
                          variant={modelSelectionMode === m ? "primary" : "ghost"}
                          onClick={() => setModelSelectionMode(m)}
                        >
                          {m}
                        </Button>
                      ))}
                      {activeRun &&
                        ["queued", "dispatching", "running", "awaiting_approval"].includes(
                          activeRun.status,
                        ) && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void handleCancelActiveRun()}
                          >
                            Cancel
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
                    {activeToolCards.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {activeToolCards.map((card) => (
                          <details
                            key={card.id}
                            className="rounded-md border border-border bg-card px-3 py-1.5 text-xs"
                          >
                            <summary className="flex cursor-pointer items-center justify-between font-mono">
                              <span>tool · {card.toolName}</span>
                              <Badge
                                tone={
                                  card.status === "done"
                                    ? "success"
                                    : card.status === "error"
                                      ? "danger"
                                      : "info"
                                }
                              >
                                {card.status}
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
                  <div className="flex items-center gap-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-1.5">
                    <input
                      type="text"
                      value={steerInput}
                      onChange={(e) => setSteerInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleLiveSteer("queue");
                      }}
                      placeholder={`Live steer active run (${activeRunId})...`}
                      className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                    />
                    <Button size="sm" variant="ghost" onClick={() => void handleLiveSteer("queue")}>
                      Queue
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleLiveSteer("interrupt")}
                    >
                      Interrupt
                    </Button>
                  </div>
                  <ChatComposer
                    value={promptInput}
                    onValueChange={setPromptInput}
                    placeholder="Describe a task for this isolated worktree..."
                    onSend={(message, { model }) => void handleSendPrompt(message, model)}
                  />
                </div>
              );
            }}
          />
        </section>
      </div>

      <SettingsDrawer
        open={settingsOpen}
        isTauri={isTauriRuntime()}
        connected={connected}
        hostId={health?.hostId ?? "host-local-desktop"}
        client={client}
        onClose={() => setSettingsOpen(false)}
        onStatusMessage={(msg) => setStatusBanner(msg)}
      />
    </div>
  );
}
