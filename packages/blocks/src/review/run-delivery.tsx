import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import { reviewRestoreResult } from "@kipivo/i18n/messages";
import { prompt, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Button, Textarea } from "@kipivo/ui";
import { useId, useState } from "react";
import { BotMarkdown } from "../bots/markdown";
import { CopyTextButton } from "../copy-text-button";
import { useAction } from "../shared";

type Run = RpcOutput["runs"]["get"];

export function CompletedRun({
  run,
  onFollowUp,
}: {
  run: Run;
  onFollowUp?: (input: RpcInput["runs"]["followUp"]) => void | Promise<void>;
}) {
  const { locale, t } = useLocale();
  const action = useAction();
  const feedbackId = useId();
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const kept = run.deliveryMode === "keep_branch";
  const feedbackInput = prompt.safeParse(feedback);
  const branch = kept ? run.branch : undefined;
  const checkout =
    branch && /^[a-z0-9][a-z0-9/_.-]*$/i.test(branch) ? `git checkout ${branch}` : null;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 rounded-panel border border-border bg-muted/50 p-4">
      {branch && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <code className="min-w-0 font-mono text-sm wrap-anywhere">{branch}</code>
          {checkout && <CopyTextButton text={checkout} label={t(m.reviewCopyCheckout)} />}
        </div>
      )}
      {!kept && run.summary && (
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t(m.reviewAnswer)}</h3>
            <CopyTextButton text={run.summary} label={t(m.copyMessage)} iconOnly />
          </div>
          <div className="min-w-0 text-sm leading-relaxed wrap-anywhere">
            <BotMarkdown content={run.summary} />
          </div>
        </div>
      )}
      {onFollowUp &&
        (editing ? (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!feedbackInput.success) return;
              void action
                .perform(() => onFollowUp({ runId: run.id, feedback: feedbackInput.data }))
                .then((ok) => {
                  if (ok) {
                    setEditing(false);
                    setFeedback("");
                  }
                });
            }}
          >
            <label htmlFor={feedbackId} className="text-sm font-semibold">
              {t(m.reviewFeedback)}
            </label>
            <Textarea
              id={feedbackId}
              required
              maxLength={32_000}
              disabled={action.pending}
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              placeholder={t(m.reviewFeedbackPlaceholder)}
            />
            {action.error !== null && (
              <p role="alert" className="text-sm text-destructive">
                {actionErrorMessage(action.error, locale)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                type="submit"
                disabled={action.pending || !feedbackInput.success}
              >
                {t(m.reviewContinue)}
              </Button>
              <Button
                disabled={action.pending}
                onClick={() => {
                  action.clearError();
                  setEditing(false);
                }}
              >
                {t(m.reviewCancel)}
              </Button>
            </div>
          </form>
        ) : (
          <Button className="justify-self-start" onClick={() => setEditing(true)}>
            {t(kept ? m.reviewFollowUpBranch : m.reviewFollowUp)}
          </Button>
        ))}
    </div>
  );
}

export function CheckpointRestore({
  run,
  onRestore,
}: {
  run: Run;
  onRestore: (input: RpcInput["runs"]["restoreCheckpoint"]) => void | Promise<void>;
}) {
  const { locale, t } = useLocale();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  if (!run.checkpointSha) return null;
  if (run.checkpointRestoreStatus === "pending")
    return (
      <p role="status" className="text-sm">
        {t(m.reviewRestorePending)}
      </p>
    );
  if (run.checkpointRestoreStatus === "restored" && run.checkpointRestoreBranch) {
    return (
      <p role="status" className="text-sm wrap-anywhere">
        {t(reviewRestoreResult, { branch: run.checkpointRestoreBranch, sha: run.checkpointSha })}
      </p>
    );
  }
  return (
    <div className="grid gap-2 border-t border-border pt-3">
      {confirming && <p className="text-sm">{t(m.reviewRestoreConfirm)}</p>}
      {action.error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {actionErrorMessage(action.error, locale)}
        </p>
      ) : (
        run.checkpointRestoreError && (
          <p role="status" className="text-sm text-destructive">
            {errorMessage(run.checkpointRestoreError, locale)}
          </p>
        )
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={action.pending}
          variant={confirming ? "primary" : undefined}
          onClick={() => {
            if (!confirming) {
              action.clearError();
              setConfirming(true);
              return;
            }
            void action
              .perform(() => onRestore({ runId: run.id }))
              .then((ok) => {
                if (ok) setConfirming(false);
              });
          }}
        >
          {t(m.reviewRestoreCheckpoint)}
        </Button>
        {confirming && (
          <Button size="sm" disabled={action.pending} onClick={() => setConfirming(false)}>
            {t(m.reviewCancel)}
          </Button>
        )}
      </div>
    </div>
  );
}
