import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { DeliveryMode, RpcOutput } from "@kipivo/protocol";
import { Badge, Button, Dialog, Textarea } from "@kipivo/ui";
import { useId, type RefObject } from "react";
import { useMessages } from "../shared";
import { parseChecks } from "./review-artifacts";

type Artifact = RpcOutput["runs"]["listArtifacts"][number];

export function HeadCommitBar({
  headSha,
  pending,
  onCopy,
}: {
  headSha: string;
  pending: boolean;
  onCopy?: () => void;
}) {
  const { t } = useMessages();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-muted-foreground">{t("review.head")}</span>
      <code className="font-mono text-xs wrap-anywhere text-foreground" title={headSha}>
        {headSha.slice(0, 12)}
      </code>
      {onCopy && (
        <Button variant="ghost" size="sm" disabled={pending} onClick={onCopy}>
          {t("review.copy")}
        </Button>
      )}
    </div>
  );
}

export function Checks({ artifact }: { artifact?: Artifact }) {
  const { t } = useMessages();
  const results = artifact && !artifact.truncated ? parseChecks(artifact.content) : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-1 text-sm font-semibold">{t("review.checks")}</h3>
      {results?.length ? (
        results.map((check, index) => (
          <Badge
            key={`${check.name}-${index}`}
            tone={check.status === "passed" ? "positive" : "danger"}
            className="leading-normal wrap-anywhere"
          >
            {check.name} · {t(`check.${check.status}`)}
          </Badge>
        ))
      ) : (
        <span className="text-sm text-muted-foreground">
          {t(
            !artifact
              ? "review.pendingChecks"
              : results
                ? "review.noChecks"
                : "review.invalidChecks",
          )}
        </span>
      )}
    </div>
  );
}

export function RejectForm({
  feedback,
  onFeedbackChange,
  pending,
  canSendBack,
  error,
  onSubmit,
  onCancel,
}: {
  feedback: string;
  onFeedbackChange: (value: string) => void;
  pending: boolean;
  canSendBack: boolean;
  error: unknown;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { t, locale } = useMessages();
  const feedbackId = useId();
  return (
    <form
      className="grid gap-3 border-t border-border pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSendBack) return;
        onSubmit();
      }}
    >
      <label htmlFor={feedbackId} className="text-sm font-semibold">
        {t("review.feedback")}
      </label>
      <Textarea
        id={feedbackId}
        maxLength={32_000}
        disabled={pending}
        value={feedback}
        onChange={(event) => onFeedbackChange(event.target.value)}
        placeholder={t("review.feedbackPlaceholder")}
      />
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {actionErrorMessage(error, locale)}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={pending} onClick={onCancel}>
          {t("review.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={pending || !canSendBack}>
          {t("review.reject")}
        </Button>
      </div>
    </form>
  );
}

export function ReviewActionBar({
  canApprove,
  canReject,
  pending,
  mergeFailed,
  rejectButtonRef,
  keepBranchButtonRef,
  approveButtonRef,
  onStartReject,
  onApprove,
}: {
  canApprove: boolean;
  canReject: boolean;
  pending: boolean;
  mergeFailed: boolean;
  rejectButtonRef: RefObject<HTMLButtonElement | null>;
  keepBranchButtonRef: RefObject<HTMLButtonElement | null>;
  approveButtonRef: RefObject<HTMLButtonElement | null>;
  onStartReject: () => void;
  onApprove: (mode: DeliveryMode) => void;
}) {
  const { t } = useMessages();
  return (
    <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap justify-end gap-2 border-t border-border bg-card/95 px-4 py-3 shadow-float backdrop-blur-sm sm:-mx-5 sm:px-5">
      {canReject && (
        <Button ref={rejectButtonRef} disabled={pending} onClick={onStartReject}>
          {t("review.reject")}
        </Button>
      )}
      {canApprove && (
        <>
          <Button
            ref={keepBranchButtonRef}
            disabled={pending}
            onClick={() => onApprove("keep_branch")}
          >
            {t("review.keepBranch")}
          </Button>
          <Button
            ref={approveButtonRef}
            variant="primary"
            disabled={pending}
            onClick={() => onApprove("squash")}
          >
            {t(mergeFailed ? "review.retryMerge" : "review.approve")}
          </Button>
        </>
      )}
    </div>
  );
}

export function TruncatedApprovalDialog({
  open,
  mode,
  mergeFailed,
  pending,
  returnFocus,
  onClose,
  onConfirm,
}: {
  open: boolean;
  mode?: DeliveryMode;
  mergeFailed: boolean;
  pending: boolean;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useMessages();
  return (
    <Dialog
      returnFocus={returnFocus}
      open={open}
      title={t("review.truncatedTitle")}
      description={t("review.truncatedBody")}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{t("review.cancel")}</Button>
        <Button variant="primary" disabled={pending} onClick={onConfirm}>
          {t(
            mode === "keep_branch"
              ? "review.keepBranch"
              : mergeFailed
                ? "review.confirmRetry"
                : "review.confirm",
          )}
        </Button>
      </div>
    </Dialog>
  );
}
