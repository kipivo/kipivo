import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, useToast } from "@kipivo/ui";
import { AgentStatus, ApprovalCardSurface } from "@kipivo/ui/components/agent";
import { AnimatePresence, m, useReducedMotion } from "@kipivo/ui/motion";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { useConsole } from "../console";
import { useHost } from "../host";
import { AiReview } from "../review/ai-review";
import { useMessages } from "../shared";
import { ApprovalActions, TerminalSource, type ApprovalDecision } from "./approval-actions";
import { ApprovalEvidence } from "./approval-interaction";

export type Approval = RpcOutput["approvals"]["get"];
const SandboxRoom = lazy(() => import("../sandbox-room"));

const approvalState = {
  pending: "waiting",
  approved: "complete",
  rejected: "idle",
  expired: "idle",
  resolved_locally: "idle",
} as const;

export function ApprovalCard({
  approval,
  onOpenRun,
  hideReject,
}: {
  approval: Approval;
  hideReject?: boolean;
  onOpenRun?: (runId: string, trigger: HTMLButtonElement) => void;
}) {
  const { client } = useConsole();
  const { locale, t } = useMessages();
  const cache = useQueryClient();
  const toast = useToast();
  const reduced = useReducedMotion();
  const { focusTerminal } = useHost();
  const mutationKey = ["approval-decision", approval.id];
  const busy = useIsMutating({ mutationKey, exact: true }) > 0;
  const decision = useMutation({
    mutationKey,
    mutationFn: (input: ApprovalDecision) =>
      client.rpc.approvals.decide({ approvalId: approval.id, ...input }),
    onSuccess: (updated, input) => {
      cache.setQueryData(
        client.queries.approval(approval.workspaceId, approval.id).queryKey,
        updated,
      );
      if (approval.botId)
        cache.setQueryData(
          client.queries.botApprovals(approval.workspaceId, approval.botId).queryKey,
          (list) => list?.map((item) => (item.id === updated.id ? updated : item)),
        );
      cache.setQueryData(
        client.queries.botActivity(approval.workspaceId).queryKey,
        (activity) =>
          activity && {
            ...activity,
            approvals: activity.approvals.filter((item) => item.id !== updated.id),
          },
      );
      if (updated.status === "approved" && input.decision === "approve") {
        toast({ title: t(input.addAllow ? "approval.allowed" : "approval.recorded") });
      } else if (updated.status === "rejected" && input.decision === "reject") {
        toast({ title: t("approval.rejected") });
      } else if (updated.status !== "pending") {
        toast({
          kind: "error",
          title: t("approval.failed"),
          description: t(`approval.status.${updated.status}`),
        });
      }
      void cache.invalidateQueries({ queryKey: keys.workspace(approval.workspaceId) });
    },
    onError: (error) => {
      const description = actionErrorMessage(error, locale);
      toast({ kind: "error", title: t("approval.failed"), description });
      void cache.invalidateQueries({ queryKey: keys.workspace(approval.workspaceId) });
    },
  });
  const [roomOpen, setRoomOpen] = useState(false);
  const roomTrigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { description, headSha, target, takeoverReason, computerId } = approval.payload;
  const runId = approval.runId;
  const takeover = approval.kind === "human_takeover";
  const merge = approval.kind === "merge_diff";
  const artifacts = useQuery({
    ...client.queries.artifacts(approval.workspaceId, runId ?? approval.id),
    enabled: merge && approval.status === "pending" && !!runId,
  });
  const preReview = artifacts.data?.find(
    ({ kind, truncated }) => kind === "ai_review" && !truncated,
  );
  const canOpenRoom = takeover && computerId && approval.status === "pending";

  function submit(input: ApprovalDecision) {
    if (cache.isMutating({ mutationKey, exact: true }) || approval.status !== "pending") return;
    decision.mutate(input);
  }

  return (
    <ApprovalCardSurface
      labelledBy={titleId}
      pending={approval.status === "pending"}
      status={
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <h3 id={titleId} className="text-sm font-semibold">
            {t(`approval.kind.${approval.kind}`)}
          </h3>
          <AnimatePresence initial={false} mode="wait">
            <m.div
              key={approval.status}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.12 }}
            >
              <AgentStatus
                state={approvalState[approval.status]}
                label={t(`approval.status.${approval.status}`)}
              />
            </m.div>
          </AnimatePresence>
        </div>
      }
    >
      {preReview && (
        <div className="mt-2">
          <AiReview content={preReview.content} />
        </div>
      )}
      {takeover && takeoverReason && (
        <p className="mt-2 text-sm">{t(`computer.reason.${takeoverReason}`)}</p>
      )}
      {description && (
        <p className="mt-2 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {description}
        </p>
      )}
      <p className="mt-2 inline-flex max-w-full flex-wrap items-baseline gap-x-2 rounded-control bg-muted px-2 py-1 text-xs">
        <span className="capitalize text-muted-foreground">
          {t(`approval.target.${target.kind}`)}
        </span>
        <code className="wrap-anywhere">{target.value}</code>
      </p>
      {approval.source === "terminal_hook" && (
        <div className="mt-2 grid gap-2">
          <TerminalSource approval={approval} />
          {focusTerminal && approval.terminalMeta?.terminalApp && (
            <Button
              className="w-fit"
              size="sm"
              onClick={() =>
                void focusTerminal(approval.id).catch(() =>
                  toast({ kind: "error", title: t("approval.focusFailed") }),
                )
              }
            >
              {t("approval.focusTerminal")}
            </Button>
          )}
        </div>
      )}
      <ApprovalEvidence approval={approval} />
      {approval.payload.minApproverRole === "owner" && (
        <p className="mt-2 text-xs text-warning">{t("approval.ownerRequired")}</p>
      )}
      {headSha && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("review.head")} <code title={headSha}>{headSha.slice(0, 12)}</code>
        </p>
      )}
      {approval.status === "pending" && approval.expiresAt && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("approval.expires")}{" "}
          <time dateTime={approval.expiresAt}>
            {new Date(approval.expiresAt).toLocaleString(locale || undefined)}
          </time>
        </p>
      )}
      {runId && onOpenRun && (
        <div className="mt-3">
          <Button
            size="sm"
            aria-haspopup="dialog"
            onClick={(event) => onOpenRun(runId, event.currentTarget)}
          >
            {t("bot.reviewRun")}
          </Button>
        </div>
      )}
      {canOpenRoom && (
        <div className="mt-3">
          <Button
            ref={roomTrigger}
            size="sm"
            variant="primary"
            aria-haspopup="dialog"
            onClick={() => setRoomOpen(true)}
          >
            {t("computer.openRoom")}
          </Button>
        </div>
      )}
      {roomOpen && (
        <Suspense
          fallback={
            <p role="status" className="mt-2 text-sm">
              {t("computer.screenLoading")}
            </p>
          }
        >
          <SandboxRoom
            approval={approval}
            trigger={roomTrigger}
            onClose={() => setRoomOpen(false)}
          />
        </Suspense>
      )}
      {!takeover && approval.status === "pending" && (
        <ApprovalActions
          approval={approval}
          hideReject={hideReject}
          busy={busy}
          error={decision.error}
          onResetError={() => decision.reset()}
          onSubmit={submit}
        />
      )}
    </ApprovalCardSurface>
  );
}
