import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Badge, Button, Textarea, useToast } from "@kipivo/ui";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { AnswerApproval, ApprovalEvidence } from "./approval-interaction";
import { AiReview } from "../review/ai-review";
import { useHost } from "../host";
import { useMessages } from "../shared";
import { useConsole } from "../console";

export type Approval = RpcOutput["approvals"]["get"];
const SandboxRoom = lazy(() => import("../sandbox-room"));
type Decision = Omit<RpcInput["approvals"]["decide"], "approvalId">;

const statusTone = {
  pending: "warning",
  approved: "positive",
  rejected: "neutral",
  expired: "neutral",
  resolved_locally: "neutral",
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
  const { focusTerminal } = useHost();
  const mutationKey = ["approval-decision", approval.id];
  const busy = useIsMutating({ mutationKey, exact: true }) > 0;
  const decision = useMutation({
    mutationKey,
    mutationFn: (input: Decision) =>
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
  const [confirming, setConfirming] = useState<
    "reject" | "block" | "approve" | "allow" | "keep_branch"
  >();
  const [issueConfirmed, setIssueConfirmed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [roomOpen, setRoomOpen] = useState(false);
  const roomTrigger = useRef<HTMLButtonElement>(null);
  const feedbackId = useId();
  const titleId = useId();
  const { description, headSha, target, requiresTruncationConfirmation } = approval.payload;
  const runId = approval.runId;
  const takeover = approval.kind === "human_takeover";
  const merge = approval.kind === "merge_diff";
  const answer = approval.kind === "agent_question" || approval.kind === "plan_review";
  const artifacts = useQuery({
    ...client.queries.artifacts(approval.workspaceId, runId ?? approval.id),
    enabled: merge && approval.status === "pending" && !!runId,
  });
  const preReview = artifacts.data?.find(
    ({ kind, truncated }) => kind === "ai_review" && !truncated,
  );
  const { takeoverReason, computerId } = approval.payload;
  const canOpenRoom = takeover && computerId && approval.status === "pending";

  function submit(input: Decision) {
    if (cache.isMutating({ mutationKey, exact: true }) || approval.status !== "pending") return;
    decision.mutate(input);
  }

  return (
    <article
      aria-labelledby={titleId}
      className={`min-w-0 rounded-panel border p-4 ${approval.status === "pending" ? "border-warning/25 bg-warning-soft/40" : "border-line bg-panel"}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={titleId} className="text-sm font-semibold">
          {t(`approval.kind.${approval.kind}`)}
        </h3>
        <Badge tone={statusTone[approval.status]}>{t(`approval.status.${approval.status}`)}</Badge>
      </div>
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
      <p className="mt-2 inline-flex max-w-full flex-wrap items-baseline gap-x-2 rounded-control bg-raised px-2 py-1 text-xs">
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
        <div className="mt-3 border-t border-line pt-3">
          {answer ? (
            <AnswerApproval approval={approval} submit={submit} busy={busy} />
          ) : confirming ? (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                submit(
                  confirming === "reject" || confirming === "block"
                    ? {
                        decision: "reject",
                        ...(confirming === "block" && { addBlock: true }),
                        ...(feedback.trim() &&
                          (merge
                            ? { feedback: feedback.trim() }
                            : approval.payload.acceptsNote
                              ? { note: feedback.trim() }
                              : {})),
                      }
                    : {
                        decision: "approve",
                        ...(confirming === "allow" && { addAllow: true }),
                        ...(confirming === "keep_branch" && {
                          deliveryMode: "keep_branch" as const,
                        }),
                        ...(requiresTruncationConfirmation && { confirmTruncated: true }),
                        ...(confirming !== "keep_branch" &&
                          issueConfirmed && { confirmIssueTransition: true }),
                      },
                );
              }}
            >
              {approval.payload.issueTransition &&
                (confirming === "approve" || confirming === "allow") && (
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={issueConfirmed}
                      onChange={(event) => setIssueConfirmed(event.target.checked)}
                    />
                    <span>
                      {t("issues.confirmTransition")}{" "}
                      <code>{approval.payload.issueTransition.target}</code>
                    </span>
                  </label>
                )}
              {confirming === "reject" || confirming === "block" ? (
                (merge || approval.payload.acceptsNote) && (
                  <div className="grid gap-1">
                    <label htmlFor={feedbackId} className="text-sm font-medium">
                      {t(merge ? "approval.feedback" : "approval.note")}
                    </label>
                    <Textarea
                      id={feedbackId}
                      maxLength={merge ? 32_000 : 4096}
                      value={feedback}
                      onChange={(event) => setFeedback(event.target.value)}
                    />
                  </div>
                )
              ) : (
                <div className="grid gap-1 text-sm">
                  {confirming === "allow" && <p>{t("approval.allowHint")}</p>}
                  {requiresTruncationConfirmation && (
                    <p className="text-warning">{t("review.truncatedBody")}</p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="submit" variant="primary" disabled={busy}>
                  {confirming === "block"
                    ? t("approval.rejectAndBlock")
                    : confirming === "reject"
                      ? t("approval.confirmReject")
                      : confirming === "allow"
                        ? t("approval.confirmAllow")
                        : confirming === "keep_branch"
                          ? t("review.keepBranch")
                          : t("approval.confirmApprove")}
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    decision.reset();
                    setConfirming(undefined);
                  }}
                >
                  {t("approval.cancel")}
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  if (requiresTruncationConfirmation || approval.payload.issueTransition) {
                    setIssueConfirmed(false);
                    setConfirming("approve");
                  } else submit({ decision: "approve" });
                }}
              >
                {t("approval.approve")}
              </Button>
              {merge && headSha && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (requiresTruncationConfirmation) setConfirming("keep_branch");
                    else submit({ decision: "approve", deliveryMode: "keep_branch" });
                  }}
                >
                  {t("review.keepBranch")}
                </Button>
              )}
              {!hideReject && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    decision.reset();
                    setConfirming("reject");
                  }}
                >
                  {t("approval.reject")}
                </Button>
              )}
              {!hideReject && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    decision.reset();
                    setConfirming("block");
                  }}
                >
                  {t("approval.rejectAndBlock")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  decision.reset();
                  setConfirming("allow");
                }}
              >
                {t("approval.allow")}
              </Button>
            </div>
          )}
          {decision.error && (
            <p className="mt-2 text-sm text-danger" role="alert">
              {actionErrorMessage(decision.error, locale)}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

function TerminalSource({ approval }: { approval: Approval }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const runners = useQuery(client.queries.runners(approval.workspaceId));
  const runner = runners.data?.find(({ id }) => id === approval.terminalRunnerId);
  return (
    <p className="text-xs text-muted-foreground">
      {[
        t("approval.terminalSource"),
        approval.terminalMeta?.agent,
        runner?.name,
        approval.terminalMeta?.projectName,
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}
