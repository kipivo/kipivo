import { RunControls } from "../console/run-controls";
import { keys, useRealtime } from "@kipivo/client/react";
import { Button, Notice } from "@kipivo/ui";
import type { RunStatus } from "@kipivo/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { AgentTimeline } from "../timeline/agent-timeline";
import { ApprovalCard } from "./bot-approval-card";
import { DiffReviewPane } from "../review/diff-review-pane";
import { RunBadge, useMessages } from "../shared";
import { useConsole } from "../console";

type RunSummary = { id: string; botId: string; title: string };
export type RunSelection = RunSummary & { trigger: HTMLButtonElement };

export function RunCard({
  workspaceId,
  run,
  liveStatus,
  onOpen,
}: {
  workspaceId: string;
  run: RunSummary;
  liveStatus?: RunStatus;
  onOpen: (run: RunSelection) => void;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const detail = useQuery(client.queries.run(workspaceId, run.id));
  const previousLiveStatus = useRef(liveStatus);
  const { refetch } = detail;
  useEffect(() => {
    // Terminal runs disappear from the activity list. Refresh the detail that replaces it.
    if (previousLiveStatus.current && !liveStatus) void refetch();
    previousLiveStatus.current = liveStatus;
  }, [liveStatus, refetch]);
  const status = liveStatus ?? detail.data?.status;
  return (
    <Button
      className="flex h-auto min-h-13 w-full bg-card shadow-card flex-wrap justify-between gap-x-3 gap-y-2 px-4 py-3 text-left"
      aria-haspopup="dialog"
      onClick={(event) => onOpen({ ...run, trigger: event.currentTarget })}
    >
      <span className="min-w-0 grow break-words">
        <span className="mb-0.5 block text-xs font-medium text-muted-foreground">
          {t("bot.runDetails")}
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
  onClose,
}: {
  workspaceId: string;
  selection: RunSelection;
  onClose: () => void;
}) {
  const { client, onForeground } = useConsole();
  const { t } = useMessages();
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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const { trigger } = selection;
    const wide = window.matchMedia("(min-width: 80rem)");
    const open = () => {
      if (dialog.open) dialog.close();
      if (wide.matches) dialog.show();
      else dialog.showModal();
      closeRef.current?.focus({ preventScroll: true });
    };
    open();
    wide.addEventListener("change", open);
    return () => {
      wide.removeEventListener("change", open);
      if (dialog.open) dialog.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [selection.trigger]);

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
      className="fixed inset-y-0 right-0 left-auto z-40 m-0 h-dvh max-h-none w-full max-w-none flex-col overflow-hidden overscroll-contain border-border bg-card text-foreground backdrop:overflow-hidden backdrop:bg-black/45 backdrop:overscroll-contain [&:not([open])]:hidden open:flex sm:w-[min(100%,42rem)] sm:border-l xl:static xl:z-auto xl:h-[min(49rem,calc(100dvh-12rem))] xl:min-h-96 xl:w-full xl:min-w-0 xl:rounded-panel xl:border xl:shadow-card motion-safe:transition-transform motion-safe:duration-200 motion-safe:starting:translate-x-5"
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
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id={titleId} className="min-w-0 text-base font-semibold wrap-anywhere">
          {selection.title}
        </h2>
        <Button ref={closeRef} size="sm" variant="ghost" onClick={dismiss}>
          {t("bot.closeRunDetails")}
        </Button>
      </header>
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain p-3 sm:p-4">
        {run.isError || events.isError || artifacts.isError || reviewComments.isError ? (
          <Notice retry={refresh} retryLabel={t("common.tryAgain")}>
            {t("bot.loadRunFailed")}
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
          </>
        )}
      </div>
    </dialog>
  );
}
