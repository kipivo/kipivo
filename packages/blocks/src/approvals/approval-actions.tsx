import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Textarea,
} from "@kipivo/ui";
import { Icon, MoreHorizontalCircle01Icon } from "@kipivo/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useConsole } from "../console/context";
import { AnswerApproval } from "./approval-interaction";

type Approval = RpcOutput["approvals"]["get"];
export type ApprovalDecision = Omit<RpcInput["approvals"]["decide"], "approvalId">;
type ConfirmKind = "reject" | "block" | "approve" | "allow" | "keep_branch";

export function ApprovalActions({
  approval,
  hideReject,
  busy,
  error,
  onResetError,
  onSubmit,
}: {
  approval: Approval;
  hideReject?: boolean;
  busy: boolean;
  error: unknown;
  onResetError: () => void;
  onSubmit: (input: ApprovalDecision) => void;
}) {
  const { locale, t } = useLocale();
  const [confirming, setConfirming] = useState<ConfirmKind>();
  const [issueConfirmed, setIssueConfirmed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const feedbackId = useId();
  const { headSha, requiresTruncationConfirmation } = approval.payload;
  const merge = approval.kind === "merge_diff";
  const answer = approval.kind === "agent_question" || approval.kind === "plan_review";

  return (
    <div className="mt-3 border-t border-border pt-3">
      {answer ? (
        <AnswerApproval approval={approval} submit={onSubmit} busy={busy} />
      ) : confirming ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(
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
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={issueConfirmed}
                  onCheckedChange={setIssueConfirmed}
                />
                <span>
                  {t(m.issuesConfirmTransition)}{" "}
                  <code>{approval.payload.issueTransition.target}</code>
                </span>
              </label>
            )}
          {confirming === "reject" || confirming === "block" ? (
            (merge || approval.payload.acceptsNote) && (
              <div className="grid gap-1">
                <label htmlFor={feedbackId} className="text-sm font-medium">
                  {t(merge ? m.approvalFeedback : m.approvalNote)}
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
              {confirming === "allow" && <p>{t(m.approvalAllowHint)}</p>}
              {requiresTruncationConfirmation && (
                <p className="text-warning">{t(m.reviewTruncatedBody)}</p>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" variant="primary" disabled={busy}>
              {confirming === "block"
                ? t(m.approvalRejectAndBlock)
                : confirming === "reject"
                  ? t(m.approvalConfirmReject)
                  : confirming === "allow"
                    ? t(m.approvalConfirmAllow)
                    : confirming === "keep_branch"
                      ? t(m.reviewKeepBranch)
                      : t(m.approvalConfirmApprove)}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                onResetError();
                setConfirming(undefined);
              }}
            >
              {t(m.approvalCancel)}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => {
              if (requiresTruncationConfirmation || approval.payload.issueTransition) {
                setIssueConfirmed(false);
                setConfirming("approve");
              } else onSubmit({ decision: "approve" });
            }}
          >
            {t(m.approvalApprove)}
          </Button>
          {merge && headSha && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                if (requiresTruncationConfirmation) setConfirming("keep_branch");
                else onSubmit({ decision: "approve", deliveryMode: "keep_branch" });
              }}
            >
              {t(m.reviewKeepBranch)}
            </Button>
          )}
          {!hideReject && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                onResetError();
                setConfirming("reject");
              }}
            >
              {t(m.approvalReject)}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="sm" variant="ghost" className="ml-auto" disabled={busy}>
                  <Icon icon={MoreHorizontalCircle01Icon} size={15} aria-hidden />
                  {t(m.approvalMoreActions)}
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={busy}
                onClick={() => {
                  onResetError();
                  setConfirming("allow");
                }}
              >
                {t(m.approvalAllow)}
              </DropdownMenuItem>
              {!hideReject && (
                <DropdownMenuItem
                  disabled={busy}
                  className="text-destructive data-highlighted:text-destructive"
                  onClick={() => {
                    onResetError();
                    setConfirming("block");
                  }}
                >
                  {t(m.approvalRejectAndBlock)}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {error ? (
        <p className="mt-2 text-sm text-destructive" role="alert">
          {actionErrorMessage(error, locale)}
        </p>
      ) : null}
    </div>
  );
}

export function TerminalSource({ approval }: { approval: Approval }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const runners = useQuery(client.queries.runners(approval.workspaceId));
  const runner = runners.data?.find(({ id }) => id === approval.terminalRunnerId);
  return (
    <p className="text-xs text-muted-foreground">
      {[
        t(m.approvalTerminalSource),
        approval.terminalMeta?.agent,
        runner?.name,
        approval.terminalMeta?.projectName,
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}
