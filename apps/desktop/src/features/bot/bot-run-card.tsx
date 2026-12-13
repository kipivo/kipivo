import type { BotPaneProps } from "./use-bot-pane";
import { SteerTask } from "./bot-actions";
import { canSteerRun } from "../../lib/task-target";
import { useStore } from "zustand";
import type { StreamStore } from "../../stores/stream-store";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { DesktopApproval } from "../cockpit/desktop-approval";
import type { Bot, BotHistoryEntry, Run } from "@kipivo/protocol/domain";
import { Button, Badge } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
export function BotRunCard({
  rpc,
  stream,
  runId,
  bot,
  snapshot,
  live,
  approvals,
  onRun,
  onSteer,
  onCancelRun,
  onRespond,
  onRefresh,
}: Pick<
  BotPaneProps,
  "rpc" | "approvals" | "onRun" | "onSteer" | "onCancelRun" | "onRespond" | "onRefresh"
> & {
  runId: string;
  stream: StreamStore;
  bot: Bot;
  snapshot: BotHistoryEntry["run"];
  live: Run | undefined;
}) {
  const t = useTranslations();
  const cards = useStore(stream, (s) => s.toolCardsByRun[runId]) ?? [];
  const [cancelling, setCancelling] = useState(false);
  const run = live && (!snapshot || live.version >= snapshot.version) ? live : snapshot;
  const label =
    run?.environment === "container" || run?.environment === "remote"
      ? t(`bot.${run.environment}`)
      : t("bot.task");
  const active =
    run && ["queued", "dispatching", "running", "awaiting_approval"].includes(run.status);
  const tone =
    run?.status === "succeeded" || run?.status === "merged"
      ? "success"
      : run && ["failed", "interrupted", "awaiting_approval"].includes(run.status)
        ? "warning"
        : active
          ? "info"
          : "neutral";
  return (
    <section
      className="space-y-2.5 rounded-panel border border-border bg-card px-3.5 py-3 shadow-xs"
      aria-label={label}
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-xs">{label}</strong>
        <Badge tone={tone} dot live={run?.status === "running"}>
          {run ? t(`status.${run.status}`) : t("bot.syncing")}
        </Badge>
        <span className="text-xs">
          {bot.folders.find((folder) => folder.id === run?.projectId)?.name}
        </span>
        <span className="font-mono text-xs text-muted-foreground" title={runId}>
          {runId.slice(0, 12)}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {active && run && (
            <Button
              size="sm"
              variant="ghost"
              disabled={cancelling}
              onClick={async () => {
                setCancelling(true);
                try {
                  await onCancelRun(run);
                } finally {
                  setCancelling(false);
                }
              }}
            >
              {t("bot.cancelRun")}
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => onRun(runId)}>
            {t("bot.openRun")}
          </Button>
        </div>
      </div>
      {live && run === live && canSteerRun(live) && (
        <SteerTask key={live.executionId ?? live.id} run={live} send={onSteer} />
      )}
      {cards.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer">
            {t("library.tools")} ({cards.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {cards.map((card) => (
              <li key={card.id} className="flex justify-between gap-2">
                <span className="truncate">{card.toolName}</span>
                <span>{t(`status.${card.status}`)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {run?.summary && <div className="whitespace-pre-wrap break-words">{run.summary}</div>}
      {run?.lastCheck && (
        <p className="text-xs text-muted-foreground">
          {t("bot.checks", { status: t(`status.${run.lastCheck.status}`) })}
        </p>
      )}
      {approvals.map((a) => (
        <DesktopApproval
          key={a.id}
          rpc={rpc}
          approval={a}
          allowAlways={false}
          onRefresh={onRefresh}
          onRespond={onRespond}
        />
      ))}
    </section>
  );
}

export function PendingMemories({
  bot,
  thread,
  rpc,
  disabled,
  open,
}: {
  bot: Bot;
  thread: string;
  rpc: CoreRpcClient;
  disabled: boolean;
  open: () => void;
}) {
  const t = useTranslations();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    void rpc.botLibrary
      .memories({ workspaceId: bot.workspaceId, botId: bot.id, source: "chat" })
      .then(
        (result) => {
          if (live) setCount(result.suggestions.filter((s) => s.threadId === thread).length);
        },
        () => {
          if (live) setCount(0);
        },
      );
    return () => {
      live = false;
    };
  }, [rpc, bot.id, bot.workspaceId, thread]);
  return count ? (
    <button
      type="button"
      className="self-start mx-5 mt-2 text-xs font-medium text-primary hover:underline"
      disabled={disabled}
      onClick={open}
    >
      {t("assist.memoryReview", { count })} →
    </button>
  ) : null;
}
