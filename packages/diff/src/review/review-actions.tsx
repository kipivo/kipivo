import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { DeliveryMode, RpcOutput } from "@kipivo/protocol";
import { Badge, Button, Dialog, Textarea } from "@kipivo/ui";
import { useId, type RefObject } from "react";
import { parseChecks } from "./review-artifacts";

type Artifact = RpcOutput["runs"]["listArtifacts"][number];
const checkLabels = {
  passed: m.checkPassed,
  failed: m.checkFailed,
  timeout: m.checkTimeout,
};

export function HeadCommitBar({
  headSha,
  pending,
  onCopy,
}: {
  headSha: string;
  pending: boolean;
  onCopy?: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-muted-foreground">{t(m.reviewHead)}</span>
      <code className="font-mono text-xs wrap-anywhere text-foreground" title={headSha}>
        {headSha.slice(0, 12)}
      </code>
      {onCopy && (
        <Button variant="ghost" size="sm" disabled={pending} onClick={onCopy}>
          {t(m.reviewCopy)}
        </Button>
      )}
    </div>
  );
}

export function Checks({ artifact }: { artifact?: Artifact }) {
  const { t } = useLocale();
  const results = artifact && !artifact.truncated ? parseChecks(artifact.content) : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-1 text-sm font-semibold">{t(m.reviewChecks)}</h3>
      {results?.length ? (
        results.map((check, index) => (
          <Badge
            key={`${check.name}-${index}`}
            tone={check.status === "passed" ? "positive" : "danger"}
            className="leading-normal wrap-anywhere"
          >
            {check.name} · {t(checkLabels[check.status])}
          </Badge>
        ))
      ) : (
        <span className="text-sm text-muted-foreground">
          {t(
            !artifact ? m.reviewPendingChecks : results ? m.reviewNoChecks : m.reviewInvalidChecks,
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
  const { locale, t } = useLocale();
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
        {t(m.reviewFeedback)}
      </label>
      <Textarea
        id={feedbackId}
        maxLength={32_000}
        disabled={pending}
        value={feedback}
        onChange={(event) => onFeedbackChange(event.target.value)}
        placeholder={t(m.reviewFeedbackPlaceholder)}
      />
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {actionErrorMessage(error, locale)}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={pending} onClick={onCancel}>
          {t(m.reviewCancel)}
        </Button>
        <Button variant="primary" type="submit" disabled={pending || !canSendBack}>
          {t(m.reviewReject)}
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
  const { t } = useLocale();
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
      {canReject && (
        <Button ref={rejectButtonRef} disabled={pending} onClick={onStartReject}>
          {t(m.reviewReject)}
        </Button>
      )}
      {canApprove && (
        <>
          <Button
            ref={keepBranchButtonRef}
            disabled={pending}
            onClick={() => onApprove("keep_branch")}
          >
            {t(m.reviewKeepBranch)}
          </Button>
          <Button
            ref={approveButtonRef}
            variant="primary"
            disabled={pending}
            onClick={() => onApprove("squash")}
          >
            {t(mergeFailed ? m.reviewRetryMerge : m.reviewApprove)}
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
  const { t } = useLocale();
  return (
    <Dialog
      returnFocus={returnFocus}
      open={open}
      title={t(m.reviewTruncatedTitle)}
      description={t(m.reviewTruncatedBody)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>{t(m.reviewCancel)}</Button>
        <Button variant="primary" disabled={pending} onClick={onConfirm}>
          {t(
            mode === "keep_branch"
              ? m.reviewKeepBranch
              : mergeFailed
                ? m.reviewConfirmRetry
                : m.reviewConfirm,
          )}
        </Button>
      </div>
    </Dialog>
  );
}
