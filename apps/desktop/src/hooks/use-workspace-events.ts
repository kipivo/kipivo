import { isTauriRuntime } from "../adapters/desktop-session";
import { useTranslations } from "@kipivo/i18n/desktop";
import { KipivoClient } from "@kipivo/client";
import { applyApprovalEvent, createApprovalInbox } from "@kipivo/features/approvals";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";
import {
  appendBoundedPty,
  createStreamBatcher,
  MAX_MESSAGES_PER_RUN,
  MAX_TOOL_CARDS_PER_RUN,
  resolveChunkPtyId,
  resolveChunkRunId,
  type ToolCallCard,
} from "@kipivo/features/stream";
import {
  readPersistedWorkspaceSeq,
  writePersistedWorkspaceSeq,
} from "../adapters/workspace-seq-storage";
type Setter<T> = import("react").Dispatch<import("react").SetStateAction<T>>;
export function useWorkspaceEvents({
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
}: {
  activeWorkspaceId: string | null;
  connected: boolean;
  userId: string | undefined;
  client: KipivoClient;
  syncWorkspaceState: (id: string) => Promise<void>;
  setMessagesByRun: Setter<Record<string, string[]>>;
  setPtyScreensById: Setter<Record<string, string>>;
  setToolCardsByRun: Setter<Record<string, ToolCallCard[]>>;
  setInbox: Setter<ReturnType<typeof createApprovalInbox>>;
  setStatusBanner: Setter<string | null>;
}) {
  const t = useTranslations();
  const [terminalEpoch, refreshTerminals] = useState(0);
  const [subscriptionAttempt, setSubscriptionAttempt] = useState(0);
  const showStreamNotice = useEffectEvent(
    (
      key:
        | "cockpit.interrupted"
        | "cockpit.reconnected"
        | "cockpit.mergeError"
        | "cockpit.restoreError"
        | "cockpit.restoreDone",
    ) => setStatusBanner(t(key)),
  );
  useEffect(() => {
    if (!isTauriRuntime() || !connected || !activeWorkspaceId) return;
    let cancelled = false;
    const subscriptionId = crypto.randomUUID();
    const decoders = new Map<string, TextDecoder>();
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
        if (subscriptionAttempt > 0) {
          await invoke("kipivo_auto_start_daemon", { userId });
          if (cancelled) return;
          await client.connect();
          if (cancelled) return;
        }
        const resumeAfterSeq = Math.max(
          client.cursors.getCursor(activeWorkspaceId),
          readPersistedWorkspaceSeq(JSON.stringify([userId, activeWorkspaceId])),
        );
        client.cursors.reset(activeWorkspaceId, resumeAfterSeq);

        unlisten = await listen<{
          subscriptionId: string;
          userId: string;
          frame: {
            workspaceId: string;
            eventName: string;
            dataJson: string;
          };
        }>("kipivo://sse-event", (event) => {
          if (event.payload.userId !== userId || event.payload.subscriptionId !== subscriptionId)
            return;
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
                refreshTerminals((n) => n + 1);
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
              if (kind === "checkpoint.restored") showStreamNotice("cockpit.restoreDone");
              if (kind === "checkpoint.restore.failed") showStreamNotice("cockpit.restoreError");
              if (kind === "pty.exited" || kind === "pty.close") refreshTerminals((n) => n + 1);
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
                parsed.entityType === "checkpoint" ||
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
                  if (targetPtyId) {
                    const decoder = decoders.get(targetPtyId) ?? new TextDecoder();
                    decoders.set(targetPtyId, decoder);
                    batcher.pushPty(
                      targetPtyId,
                      decoder.decode(
                        Uint8Array.from(decoded, (c) => c.charCodeAt(0)),
                        { stream: true },
                      ),
                    );
                  }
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
          subscriptionId,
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
      void invoke("kipivo_unsubscribe_events", { subscriptionId }).catch(() => {});
    };
  }, [activeWorkspaceId, client, connected, syncWorkspaceState, subscriptionAttempt]);
  return terminalEpoch;
}
