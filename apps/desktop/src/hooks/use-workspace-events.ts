import type { StreamStore } from "../stores/stream-store";
import { isTauriRuntime } from "../adapters/desktop-session";
import { useTranslations } from "@kipivo/i18n/desktop";
import { KipivoClient } from "@kipivo/client";
import { WorkspaceEventSchema } from "@kipivo/protocol/client";
import type { createWorkspaceSync } from "../lib/workspace-sync";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";
import { createStreamBatcher, resolveChunkPtyId, resolveChunkRunId } from "@kipivo/features/stream";
export function useWorkspaceEvents({
  activeWorkspaceId,
  connected,
  userId,
  client,
  coordinator,
  stream,
  setStatusBanner,
}: {
  activeWorkspaceId: string | null;
  connected: boolean;
  userId: string | undefined;
  client: KipivoClient;
  coordinator: Pick<ReturnType<typeof createWorkspaceSync>, "receive" | "ready" | "cursor">;
  stream: StreamStore;
  setStatusBanner: (message: string) => void;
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
    const { flush, startTool, finishTool } = stream.getState();
    const batcher = createStreamBatcher((batch) => {
      if (!cancelled) flush(batch);
    }, 40);

    void (async () => {
      try {
        if (subscriptionAttempt > 0) {
          await invoke("kipivo_auto_start_daemon", { userId });
          if (cancelled) return;
          await client.connect();
          if (cancelled) return;
        }
        const resumeAfterSeq = coordinator.cursor(activeWorkspaceId);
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
              }
              const lastSeq = typeof parsed.lastSeq === "number" ? parsed.lastSeq : 0;
              coordinator.ready(activeWorkspaceId, lastSeq, subscriptionAttempt > 0);
              return;
            }
            if (event.payload.frame.eventName === "workspace_event") {
              const result = WorkspaceEventSchema.safeParse(parsed);
              if (!result.success) {
                reconnect();
                return;
              }
              if (!coordinator.receive(result.data)) return;
              const kind = parsed.kind;
              if (kind === "checkpoint.restored") showStreamNotice("cockpit.restoreDone");
              if (kind === "checkpoint.restore.failed") showStreamNotice("cockpit.restoreError");
              if (kind === "pty.exited" || kind === "pty.close") refreshTerminals((n) => n + 1);
              if (kind === "merge.failed") showStreamNotice("cockpit.mergeError");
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
                startTool(targetRunId, { id: callId, toolName, status: "running", argsPreview });
              } else if (kind === "tool.result" && typeof payload.toolCallId === "string") {
                finishTool(targetRunId, payload.toolCallId, Boolean(payload.isError));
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
  }, [activeWorkspaceId, client, connected, coordinator, subscriptionAttempt, stream]);
  return terminalEpoch;
}
