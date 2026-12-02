import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { RunControls } from "../console/run-controls";
import { keys, useRealtime } from "@kipivo/client/react";
import { Button, Notice, OverlayContainer } from "@kipivo/ui";
import { ArrowRight01Icon, GitBranchIcon, Icon } from "@kipivo/ui/icons";
import type { RunStatus } from "@kipivo/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { AgentTimeline } from "../timeline/agent-timeline";
import { ApprovalCard } from "./bot-approval-card";
import { DiffReviewPane } from "../review/diff-review-pane";
import { RunElapsed } from "../timeline/run-elapsed";
import { RunBadge } from "../shared";
import { useConsole } from "../console";

type RunSummary = { id: string; botId: string; title: string };
export type RunSelection = RunSummary & { trigger: HTMLButtonElement };

export function RunCard({
  workspaceId,
  run,
  liveStatus,
  compact = false,
  onOpen,
}: {
  workspaceId: string;
  run: RunSummary;
  liveStatus?: RunStatus;
  compact?: boolean;
  onOpen: (run: RunSelection) => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const detail = useQuery(client.queries.run(workspaceId, run.id));
  const previousLiveStatus = useRef(liveStatus);
  const { refetch } = detail;
  useEffect(() => {
    // Terminal runs disappear from the activity list. Refresh the detail that replaces it.
    if (previousLiveStatus.current && !liveStatus) void refetch();
    previousLiveStatus.current = liveStatus;
  }, [liveStatus, refetch]);
  const status = liveStatus ?? detail.data?.status;
  if (compact) {
    const info = detail.data;
    const start = info?.startedAt;
    return (
      <Button
        variant="ghost"
        className="h-auto min-h-11 w-full justify-start gap-2.5 rounded-control border border-border px-2.5 py-2 text-left"
        aria-haspopup="dialog"
        onClick={(event) => onOpen({ ...run, trigger: event.currentTarget })}
      >
        <Icon
          icon={GitBranchIcon}
          size={17}
          aria-hidden
          className="shrink-0 text-muted-foreground"
        />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="sr-only">{t(m.botRunDetails)}</span>
          <span className="truncate font-medium" title={run.title}>
            {run.title}
          </span>
          {info && (
            <span className="truncate text-xs font-normal text-muted-foreground">
              {[info.subagentLabel, info.executor, info.model].filter(Boolean).join(" · ")}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {start && (info.finishedAt || status === "running") && (
            <span className="hidden sm:inline">
              <RunElapsed start={start} end={info.finishedAt} />
            </span>
          )}
          {status && <RunBadge status={status} />}
          <Icon icon={ArrowRight01Icon} size={15} aria-hidden className="text-muted-foreground" />
        </span>
      </Button>
    );
  }
  return (
    <Button
      className="flex h-auto min-h-13 w-full bg-card shadow-card flex-wrap justify-between gap-x-3 gap-y-2 px-4 py-3 text-left"
      aria-haspopup="dialog"
      onClick={(event) => onOpen({ ...run, trigger: event.currentTarget })}
    >
      <span className="min-w-0 grow break-words">
        <span className="mb-0.5 block text-xs font-medium text-muted-foreground">
          {t(m.botRunDetails)}
        </span>
        <span className="block wrap-anywhere">{run.title}</span>
        {detail.data && (
          <span className="block text-xs wrap-anywhere text-muted-foreground">
            {[detail.data.subagentLabel, detail.data.executor, detail.data.model]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </span>
      {status && <RunBadge status={status} />}
    </Button>
  );
}

export const inspectorLayout =
  "grid min-w-0 items-stretch gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(23rem,1.05fr)]";

export function RunInspector({
  workspaceId,
  selection,
  workbench = false,
  fallbackFocus,
  onClose,
}: {
  workspaceId: string;
  selection: RunSelection;
  workbench?: boolean;
  fallbackFocus?: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { client, onForeground } = useConsole();
  const { t } = useLocale();
  const cache = useQueryClient();
  const [runId, setRunId] = useState(selection.id);
  const run = useQuery(client.queries.run(workspaceId, runId));
  const events = useQuery(client.queries.events(workspaceId, runId));
  const artifacts = useQuery(client.queries.artifacts(workspaceId, runId));
  const reviewComments = useQuery({
    ...client.queries.reviewComments(workspaceId, runId),
    enabled: run.data?.status === "rejected",
  });
  const approvals = useQuery(client.queries.botApprovals(workspaceId, selection.botId));
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useRealtime(client, { workspaceId, runIds: [runId], onForeground });

  const { trigger } = selection;

  useEffect(() => {
    const dialog = dialogRef.current;
    const fallback = fallbackFocus?.current;
    if (!dialog) return;
    const wide = window.matchMedia("(min-width: 80rem)");
    const open = () => {
      if (dialog.open) dialog.close();
      if (wide.matches && !workbench) dialog.show();
      else dialog.showModal();
      closeRef.current?.focus({ preventScroll: true });
    };
    open();
    if (!workbench) wide.addEventListener("change", open);
    return () => {
      wide.removeEventListener("change", open);
      if (dialog.open) dialog.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
      if (document.activeElement !== trigger) fallback?.focus({ preventScroll: true });
    };
  }, [fallbackFocus, trigger, workbench]);

  function dismiss() {
    dialogRef.current?.close();
    onClose();
  }

  const refresh = () => void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
  const relatedApprovals = approvals.data?.filter((item) => item.runId === runId) ?? [];
  const pendingApprovals = relatedApprovals.filter((item) => item.status === "pending");
  const mergeApproval = pendingApprovals.find(
    (item) => item.kind === "merge_diff" && item.payload.headSha === run.data?.headSha,
  );
  const latestApproval = relatedApprovals.at(0);
  const visibleApprovals = pendingApprovals.length
    ? pendingApprovals
    : latestApproval
      ? [latestApproval]
      : [];
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={`fixed inset-y-0 right-0 left-auto z-40 m-0 h-dvh max-h-none w-full max-w-none flex-col overflow-hidden overscroll-contain border-border bg-card text-foreground [&:not([open])]:hidden open:flex sm:w-[min(100%,42rem)] sm:border-l ${
        workbench
          ? "backdrop:bg-foreground/40 dark:backdrop:bg-background/75 xl:inset-3 xl:m-auto xl:h-[calc(100dvh-1.5rem)] xl:w-[min(calc(100%-1.5rem),88rem)] xl:rounded-panel xl:border xl:shadow-float"
          : "backdrop:bg-black/45 xl:static xl:z-auto xl:h-[min(49rem,calc(100dvh-12rem))] xl:min-h-96 xl:w-full xl:min-w-0 xl:rounded-panel xl:border xl:shadow-card motion-safe:transition-transform motion-safe:duration-200 motion-safe:starting:translate-x-5"
      }`}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.currentTarget.matches(":modal")
        ) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      <OverlayContainer.Provider value={workbench ? dialogRef : undefined}>
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 id={titleId} className="min-w-0 text-base font-semibold wrap-anywhere">
            {runId === selection.id ? selection.title : t(m.botRunDetails)}
          </h2>
          <Button ref={closeRef} size="sm" variant="ghost" onClick={dismiss}>
            {t(m.botCloseRunDetails)}
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-4">
          <div className="grid min-w-0 gap-3">
            {run.isError || events.isError || artifacts.isError || reviewComments.isError ? (
              <Notice retry={refresh} retryLabel={t(m.commonTryAgain)}>
                {t(m.botLoadRunFailed)}
              </Notice>
            ) : (
              <>
                {visibleApprovals.map((approval) => (
                  <ApprovalCard
                    key={approval.id}
                    approval={approval}
                    hideReject={
                      approval.id === mergeApproval?.id &&
                      !!artifacts.data?.some(({ kind }) => kind === "diff")
                    }
                  />
                ))}
                <RunControls workspaceId={workspaceId} run={run.data} />
                <div
                  className={`grid min-w-0 items-start gap-3 ${workbench ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]" : ""}`}
                >
                  <AgentTimeline
                    run={run.data}
                    events={events.data}
                    rawLog={artifacts.data?.find(({ kind }) => kind === "raw_log")}
                    files={client.files}
                    onCancel={async (input) => {
                      await client.rpc.runs.cancel(input);
                      refresh();
                    }}
                  />
                  <DiffReviewPane
                    run={run.data}
                    artifacts={artifacts.data}
                    files={client.files}
                    reviewComments={reviewComments.data}
                    onReject={
                      mergeApproval
                        ? async ({ feedback, inlineComments }) => {
                            await client.rpc.approvals.decide({
                              approvalId: mergeApproval.id,
                              decision: "reject",
                              feedback,
                              inlineComments,
                            });
                            refresh();
                            dismiss();
                          }
                        : undefined
                    }
                    onResolveConflict={async (input) => {
                      const next = await client.rpc.runs.resolveConflict(input);
                      refresh();
                      setRunId(next.id);
                    }}
                    onFollowUp={async (input) => {
                      await client.rpc.runs.followUp(input);
                      refresh();
                      dismiss();
                    }}
                    onRestoreCheckpoint={async (input) => {
                      await client.rpc.runs.restoreCheckpoint(input);
                      refresh();
                    }}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </OverlayContainer.Provider>
    </dialog>
  );
}
