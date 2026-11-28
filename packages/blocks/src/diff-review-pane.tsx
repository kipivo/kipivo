import { actionErrorMessage, errorMessage } from "@kipivo/i18n";
import { canTransition, mergeError, prompt, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Badge, Button, Dialog, ScrollArea, Textarea } from "@kipivo/ui";
import { useId, useMemo, useRef, useState } from "react";
import { useHost } from "./host";
import { diffLineStyle, parseChecks } from "./review-artifacts";
import { Panel, RunBadge, useAction, useMessages } from "./shared";

type Run = RpcOutput["runs"]["get"];
type Artifact = RpcOutput["runs"]["listArtifacts"][number];
const emptyArtifacts: readonly Artifact[] = [];

function UnifiedDiff({ content }: { content: string }) {
  const { t } = useMessages();
  const lines = useMemo(() => content.replace(/\n$/, "").split("\n"), [content]);
  const [page, setPage] = useState(0);
  if (content === "")
    return <p className="p-4 text-sm text-muted-foreground">{t("review.noChanges")}</p>;
  const pageSize = 500;
  const maxPage = Math.ceil(lines.length / pageSize) - 1;
  const current = Math.min(page, maxPage);
  const offset = current * pageSize;
  const visible = lines.slice(offset, offset + pageSize);
  return (
    <>
      <ScrollArea label={t("review.diff")} className="max-h-[28rem]">
        <pre className="w-max min-w-full py-2 font-mono text-xs leading-6">
          <code>
            {visible.map((line, index) => (
              <span key={offset + index} className={`flex min-w-full ${diffLineStyle(line)}`}>
                <span
                  aria-hidden="true"
                  className="w-12 shrink-0 px-2 text-right text-muted-foreground select-none"
                >
                  {offset + index + 1}
                </span>
                <span className="pr-4 whitespace-pre">
                  {line}
                  {"\n"}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </ScrollArea>
      {maxPage > 0 && (
        <nav
          aria-label={t("review.diff")}
          className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-2"
        >
          <span role="status" className="font-mono text-xs text-muted-foreground">
            {offset + 1}–{offset + visible.length} / {lines.length}
          </span>
          <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
            {t("review.previousLines")}
          </Button>
          <Button size="sm" disabled={current >= maxPage} onClick={() => setPage(current + 1)}>
            {t("review.nextLines")}
          </Button>
        </nav>
      )}
    </>
  );
}

function Checks({ artifact }: { artifact?: Artifact }) {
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

export interface DiffReviewPaneProps {
  run?: Run | null;
  artifacts?: readonly Artifact[];
  onApprove?: (input: RpcInput["runs"]["approve"]) => void | Promise<void>;
  onReject?: (input: RpcInput["runs"]["reject"]) => void | Promise<void>;
}

export function DiffReviewPane(props: DiffReviewPaneProps) {
  const run = props.run;
  return <ReviewPane key={run ? `${run.id}:${run.headSha}:${run.status}` : "empty"} {...props} />;
}

function ReviewPane({ run, artifacts = emptyArtifacts, onApprove, onReject }: DiffReviewPaneProps) {
  const { t, i18n } = useMessages();
  const host = useHost();
  const action = useAction();
  const feedbackId = useId();
  const approveButton = useRef<HTMLButtonElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState<{ content: string } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [copied, setCopied] = useState(false);
  const diff = artifacts.find((item) => item.kind === "diff");
  const checks = artifacts.find((item) => item.kind === "checks");
  const mergeFailed = !!run && mergeError.safeParse(run.errorCode).success;
  const headSha = run?.headSha;
  const canApprove =
    !!run && canTransition(run.status, "merging") && !!headSha && !!diff && !!onApprove;
  const canReject = !!run && canTransition(run.status, "rejected") && !!onReject;
  const confirmOpen = canApprove && diff.truncated && confirmation?.content === diff.content;
  const parsedFeedback = prompt.safeParse(feedback);

  async function approve(confirmed = false) {
    if (!canApprove || !headSha) return;
    if (diff.truncated && !confirmed) {
      action.clearError();
      setConfirmation({ content: diff.content });
      return;
    }
    if (confirmed && !confirmOpen) return;
    setConfirmation(null);
    await action.perform(() =>
      onApprove({ runId: run.id, headSha, ...(confirmed ? { confirmTruncated: true } : {}) }),
    );
  }

  return (
    <Panel title={t("review.title")} aside={run && <RunBadge status={run.status} />}>
      <div className="grid gap-4 p-4 sm:p-5">
        {headSha && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-muted-foreground">{t("review.head")}</span>
            <code className="font-mono text-xs wrap-anywhere text-ink" title={headSha}>
              {headSha.slice(0, 12)}
            </code>
            {host.copyText && (
              <Button
                variant="ghost"
                size="sm"
                disabled={action.pending}
                onClick={() =>
                  void action.perform(async () => {
                    await host.copyText?.(headSha);
                    setCopied(true);
                  })
                }
              >
                {t("review.copy")}
              </Button>
            )}
            {copied && (
              <span role="status" className="text-xs text-positive">
                {t("review.copied")}
              </span>
            )}
          </div>
        )}
        {mergeFailed && run.errorCode && (
          <p
            role="status"
            className="rounded-control border border-danger/25 bg-danger-soft p-3 text-sm text-danger"
          >
            {errorMessage(i18n, run.errorCode)}
          </p>
        )}
        {diff?.truncated && (
          <div className="rounded-control border border-warning/30 bg-warning-soft p-3 text-sm text-warning">
            <p className="font-semibold">{t("review.truncatedTitle")}</p>
            <p className="mt-1">{t("review.truncatedBody")}</p>
          </div>
        )}
        {diff ? (
          <div className="min-w-0 rounded-control border border-line">
            <h3 className="border-b border-line bg-raised px-3 py-2 text-xs font-semibold text-muted-foreground">
              {t("review.diff")}
            </h3>
            <UnifiedDiff content={diff.content} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("review.empty")}</p>
        )}
        {(diff || checks || canReject) && <Checks artifact={checks} />}
        {action.error !== null && !rejecting && (
          <p role="alert" className="text-sm text-danger">
            {actionErrorMessage(i18n, action.error)}
          </p>
        )}
        {(canApprove || canReject) && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
            {canReject && (
              <Button
                ref={rejectButton}
                disabled={action.pending}
                onClick={() => {
                  action.clearError();
                  setRejecting(true);
                }}
              >
                {t("review.reject")}
              </Button>
            )}
            {canApprove && (
              <Button
                ref={approveButton}
                variant="primary"
                disabled={action.pending}
                onClick={() => void approve()}
              >
                {t(mergeFailed ? "review.retryMerge" : "review.approve")}
              </Button>
            )}
          </div>
        )}
      </div>
      <Dialog
        returnFocus={approveButton}
        open={confirmOpen}
        title={t("review.truncatedTitle")}
        description={t("review.truncatedBody")}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setConfirmation(null)}>{t("review.cancel")}</Button>
          <Button variant="primary" disabled={action.pending} onClick={() => void approve(true)}>
            {t(mergeFailed ? "review.confirmRetry" : "review.confirm")}
          </Button>
        </div>
      </Dialog>
      <Dialog
        returnFocus={rejectButton}
        open={canReject && rejecting}
        title={t("review.reject")}
        onOpenChange={(open) => {
          if (!action.pending) setRejecting(open);
        }}
      >
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canReject || !parsedFeedback.success) return;
            void action
              .perform(() => onReject({ runId: run.id, feedback: parsedFeedback.data }))
              .then((ok) => {
                if (ok) {
                  setRejecting(false);
                  setFeedback("");
                }
              });
          }}
        >
          <label htmlFor={feedbackId} className="text-sm font-semibold">
            {t("review.feedback")}
          </label>
          <Textarea
            id={feedbackId}
            required
            maxLength={32_000}
            disabled={action.pending}
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            placeholder={t("review.feedbackPlaceholder")}
          />
          {action.error !== null && (
            <p role="alert" className="text-sm text-danger">
              {actionErrorMessage(i18n, action.error)}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button disabled={action.pending} onClick={() => setRejecting(false)}>
              {t("review.cancel")}
            </Button>
            <Button
              variant="primary"
              type="submit"
              disabled={action.pending || !parsedFeedback.success}
            >
              {t("review.reject")}
            </Button>
          </div>
        </form>
      </Dialog>
    </Panel>
  );
}
