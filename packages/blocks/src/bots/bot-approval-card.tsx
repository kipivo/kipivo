import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { approvalExpiresIn } from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Badge, Button, useToast } from "@kipivo/ui";
import {
  AgentStatus,
  ApprovalCardSurface,
  ApprovalCountdown,
  ApprovalDetails,
  type ApprovalDetailItem,
  type ApprovalRisk,
} from "@kipivo/ui/components/agent";
import { Alert02Icon, Icon } from "@kipivo/ui/icons";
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
  const risk: ApprovalRisk =
    approval.payload.minApproverRole === "owner" ||
    approval.payload.patchTruncated ||
    approval.kind === "shell_command"
      ? "high"
      : approval.kind === "agent_question" || approval.kind === "plan_review"
        ? "low"
        : "medium";
  const detailItems: ApprovalDetailItem[] = [
    { label: t(`approval.target.${target.kind}`), value: target.value, mono: true },
    ...(headSha
      ? [
          {
            label: t("review.head"),
            value: <code title={headSha}>{headSha.slice(0, 12)}</code>,
            mono: true,
          },
        ]
      : []),
    ...(approval.payload.minApproverRole === "owner"
      ? [
          {
            label: t("team.role"),
            value: <span className="font-medium text-warning">{t("approval.ownerRequired")}</span>,
          },
        ]
      : []),
    ...(approval.status === "pending" && approval.expiresAt
      ? [
          {
            label: t("approval.expires"),
            value: (
              <ApprovalCountdown
                expiresAt={approval.expiresAt}
                locale={locale || undefined}
                formatLabel={(time) => approvalExpiresIn({ time }, { locale })}
                expiredLabel={t("approval.expiredNow")}
              />
            ),
          },
        ]
      : []),
  ];

  function submit(input: ApprovalDecision) {
    if (cache.isMutating({ mutationKey, exact: true }) || approval.status !== "pending") return;
    decision.mutate(input);
  }

  return (
    <ApprovalCardSurface
      labelledBy={titleId}
      pending={approval.status === "pending"}
      risk={risk}
      status={
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 id={titleId} className="text-sm font-semibold">
              {t(`approval.kind.${approval.kind}`)}
            </h3>
            {approval.status === "pending" && risk === "high" && (
              <Badge tone="danger" className="gap-1">
                <Icon icon={Alert02Icon} size={12} aria-hidden />
                {t("approval.riskHigh")}
              </Badge>
            )}
          </div>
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
        <div className="mb-3">
          <AiReview content={preReview.content} />
        </div>
      )}
      {takeover && takeoverReason && (
        <p className="text-sm">{t(`computer.reason.${takeoverReason}`)}</p>
      )}
      {description && (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {description}
        </p>
      )}
      <ApprovalDetails items={detailItems} />
      {approval.source === "terminal_hook" && (
        <div className="mt-3 grid gap-2">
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
