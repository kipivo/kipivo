import type { KipivoClient } from "@kipivo/client/react";
import { AttachmentList } from "../attachments";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import {
  canTransition,
  isTerminal,
  mergeError,
  parseUnifiedDiff,
  prompt,
  type DeliveryMode,
  type RpcInput,
  type RpcOutput,
} from "@kipivo/protocol";
import { Badge, Button, Dialog, Textarea, useToast } from "@kipivo/ui";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useHost } from "../host";
import { parseChecks } from "./review-artifacts";
import { Panel, RunBadge, useAction, useMessages } from "../shared";
import { CheckpointRestore, CompletedRun } from "./run-delivery";
import {
  ReviewCommentEditor,
  ReviewCommentList,
  selectLine,
  type CommentDraft,
  type CommentSelection,
  type ReviewCommentRecord,
} from "./review-comments";
import { AiReview } from "./ai-review";
import { VisualPreview } from "./visual-preview";
import { UnifiedDiff } from "./unified-diff";

type Run = RpcOutput["runs"]["get"];
type Artifact = RpcOutput["runs"]["listArtifacts"][number];
const emptyArtifacts: readonly Artifact[] = [];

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
  files?: KipivoClient["files"];
  onApprove?: (input: RpcInput["runs"]["approve"]) => void | Promise<void>;
  onReject?: (input: RpcInput["runs"]["reject"]) => void | Promise<void>;
  reviewComments?: readonly ReviewCommentRecord[];
  onResolveConflict?: (input: RpcInput["runs"]["resolveConflict"]) => void | Promise<void>;
  onFollowUp?: (input: RpcInput["runs"]["followUp"]) => void | Promise<void>;
  onRestoreCheckpoint?: (input: RpcInput["runs"]["restoreCheckpoint"]) => void | Promise<void>;
}

export function DiffReviewPane(props: DiffReviewPaneProps) {
  const run = props.run;
  return <ReviewPane key={run ? `${run.id}:${run.headSha}:${run.status}` : "empty"} {...props} />;
}

function ReviewPane({
  run,
  artifacts = emptyArtifacts,
  files,
  onApprove,
  onReject,
  reviewComments,
  onResolveConflict,
  onFollowUp,
  onRestoreCheckpoint,
}: DiffReviewPaneProps) {
  const { t, locale } = useMessages();
  const host = useHost();
  const toast = useToast();
  const action = useAction();
  const feedbackId = useId();
  const approveButton = useRef<HTMLButtonElement>(null);
  const keepBranchButton = useRef<HTMLButtonElement>(null);
  const approvalTrigger = useRef<HTMLButtonElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState<{ content: string; mode: DeliveryMode } | null>(
    null,
  );
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [drafts, setDrafts] = useState<CommentDraft[]>([]);
  const [selection, setSelection] = useState<CommentSelection>();
  const nextDraftKey = useRef(0);
  const diff = artifacts.find((item) => item.kind === "diff");
  const fileCount = useMemo(() => (diff ? parseUnifiedDiff(diff.content).length : 0), [diff]);
  const [selectedFile, setSelectedFile] = useState(0);
  const checks = artifacts.find((item) => item.kind === "checks");
  const preview = artifacts.find((item) => item.kind === "visual_preview" && !item.truncated);
  const preReview = artifacts.find((item) => item.kind === "ai_review" && !item.truncated);
  const mergeFailure = mergeError.safeParse(run?.errorCode);
  const mergeFailed = mergeFailure.success;
  const mergeMessage = mergeFailure.success ? errorMessage(mergeFailure.data, locale) : undefined;
  const mergeTitle = t("review.mergeFailed");
  const runId = run?.id;
  useEffect(() => {
    if (runId && mergeMessage) {
      toast({ id: `merge-${runId}`, kind: "error", title: mergeTitle, description: mergeMessage });
    }
  }, [runId, mergeMessage, mergeTitle, toast]);
  const headSha = run?.headSha;
  const canApprove =
    !!run && canTransition(run.status, "merging") && !!headSha && !!diff && !!onApprove;
  const canReject = !!run && canTransition(run.status, "rejected") && !!onReject;
  const confirmOpen = canApprove && diff.truncated && confirmation?.content === diff.content;
  const parsedFeedback = prompt.safeParse(feedback);
  const canSendBack =
    !!run && !!onReject && canReject && (parsedFeedback.success || drafts.length > 0);
  const canResolve =
    run?.status === "awaiting_review" && run.errorCode === "merge_conflict" && onResolveConflict;

  async function approve(mode: DeliveryMode, confirmed = false) {
    if (!canApprove || !headSha) return;
    if (diff.truncated && !confirmed) {
      approvalTrigger.current =
        mode === "keep_branch" ? keepBranchButton.current : approveButton.current;
      action.clearError();
      setConfirmation({ content: diff.content, mode });
      return;
    }
    if (confirmed && !confirmOpen) return;
    setConfirmation(null);
    await action.perform(async () => {
      try {
        await onApprove({
          runId: run.id,
          headSha,
          deliveryMode: mode,
          ...(confirmed ? { confirmTruncated: true } : {}),
        });
        toast({ title: t("review.approved") });
      } catch (error) {
        toast({
          kind: "error",
          title: t("review.approveFailed"),
          description: actionErrorMessage(error, locale),
        });
        throw error;
      }
    });
  }

  const rejectForm = canReject && (
    <form
      className="grid gap-3 border-t border-line pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSendBack) return;
        void action
          .perform(async () => {
            try {
              await onReject({
                runId: run.id,
                ...(parsedFeedback.success && { feedback: parsedFeedback.data }),
                inlineComments: drafts.map(({ key: _key, ...comment }) => comment),
              });
              toast({ title: t("review.rejected") });
            } catch (error) {
              toast({
                kind: "error",
                title: t("review.rejectFailed"),
                description: actionErrorMessage(error, locale),
              });
              throw error;
            }
          })
          .then((ok) => {
            if (ok) {
              setRejecting(false);
              setFeedback("");
              setDrafts([]);
              setSelection(undefined);
            }
          });
      }}
    >
      <label htmlFor={feedbackId} className="text-sm font-semibold">
        {t("review.feedback")}
      </label>
      <Textarea
        id={feedbackId}
        maxLength={32_000}
        disabled={action.pending}
        value={feedback}
        onChange={(event) => setFeedback(event.target.value)}
        placeholder={t("review.feedbackPlaceholder")}
      />
      {action.error !== null && (
        <p role="alert" className="text-sm text-danger">
          {actionErrorMessage(action.error, locale)}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          disabled={action.pending}
          onClick={() => {
            action.clearError();
            setRejecting(false);
          }}
        >
          {t("review.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={action.pending || !canSendBack}>
          {t("review.reject")}
        </Button>
      </div>
    </form>
  );

  function shortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      action.pending ||
      confirmation ||
      rejecting ||
      selection
    )
      return;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      target.closest("input, textarea, select, [contenteditable], [role=dialog] [role=dialog]")
    )
      return;
    if ((event.key === "j" || event.key === "k") && fileCount > 1) {
      event.preventDefault();
      const direction = event.key === "j" ? 1 : -1;
      setSelectedFile(
        (index) => (Math.min(index, fileCount - 1) + direction + fileCount) % fileCount,
      );
    } else if (event.key === "c" && canReject) {
      const line = target.closest<HTMLButtonElement>("[data-review-comment]");
      const firstLine =
        event.currentTarget.querySelector<HTMLButtonElement>("[data-review-comment]");
      if (line || firstLine) event.preventDefault();
      if (line) line.click();
      else firstLine?.focus();
    } else if (event.key === "a" && canApprove) {
      event.preventDefault();
      void approve("squash");
    } else if (event.key === "r" && canReject) {
      event.preventDefault();
      rejectButton.current?.click();
    }
  }

  return (
    <Panel
      title={t("review.title")}
      aside={
        run?.status === "completed" ? (
          <Badge tone="positive">
            {t(
              run.deliveryMode === "keep_branch"
                ? "review.branchKept"
                : "review.noChangesCompleted",
            )}
          </Badge>
        ) : (
          run && <RunBadge status={run.status} />
        )
      }
    >
      <div
        className="grid min-w-0 gap-4 p-4 sm:p-5"
        tabIndex={0}
        onKeyDown={shortcut}
        aria-keyshortcuts="J K C A R"
        aria-label={t("review.keyboard")}
      >
        {(diff || checks || canReject) && <Checks artifact={checks} />}
        <AiReview content={preReview?.content} />
        {preview && files && <VisualPreview content={preview.content} files={files} />}
        {run?.status === "completed" && <CompletedRun run={run} onFollowUp={onFollowUp} />}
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
                    try {
                      await host.copyText?.(headSha);
                      toast({ title: t("review.copied") });
                    } catch {
                      toast({ kind: "error", title: t("review.copyFailed") });
                    }
                  })
                }
              >
                {t("review.copy")}
              </Button>
            )}
          </div>
        )}
        {mergeMessage && (
          <p
            role="status"
            className="rounded-control border border-danger/25 bg-danger-soft p-3 text-sm text-danger"
          >
            {mergeMessage}
          </p>
        )}
        {run && canResolve && (
          <Button
            className="justify-self-start"
            variant="primary"
            disabled={action.pending}
            onClick={() => void action.perform(() => canResolve({ runId: run.id }))}
          >
            {t("review.resolveConflict")}
          </Button>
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
            <UnifiedDiff
              content={diff.content}
              selectedFile={selectedFile}
              onSelectFile={setSelectedFile}
              onSelectLine={
                canReject && drafts.length < 50
                  ? (line, extend) => setSelection((current) => selectLine(line, extend, current))
                  : undefined
              }
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("review.empty")}</p>
        )}
        {selection && (
          <ReviewCommentEditor
            key={`${selection.key ?? "new"}:${selection.filePath}:${selection.side}:${selection.lineStart}:${selection.lineEnd}`}
            selected={selection}
            onSave={(comment) => {
              const key = selection.key ?? ++nextDraftKey.current;
              setDrafts((items) =>
                selection.key === undefined
                  ? [...items, { ...comment, key }]
                  : items.map((item) => (item.key === key ? { ...comment, key } : item)),
              );
              setSelection(undefined);
            }}
            onCancel={() => setSelection(undefined)}
          />
        )}
        <ReviewCommentList
          drafts={drafts}
          history={reviewComments}
          onEdit={setSelection}
          onDelete={(key) => {
            setDrafts((items) => items.filter((item) => item.key !== key));
            if (selection?.key === key) setSelection(undefined);
          }}
        />
        {files && (
          <AttachmentList
            client={files}
            ids={[
              ...(run?.fileIds ?? []),
              ...artifacts.flatMap((artifact) =>
                artifact.fileId && artifact.kind !== "raw_log" ? [artifact.fileId] : [],
              ),
            ]}
          />
        )}
        {run && isTerminal(run.status) && onRestoreCheckpoint && (
          <CheckpointRestore run={run} onRestore={onRestoreCheckpoint} />
        )}
        {action.error !== null && !rejecting && (
          <p role="alert" className="text-sm text-danger">
            {actionErrorMessage(action.error, locale)}
          </p>
        )}
        {run?.botId && rejecting && rejectForm}
        {(!run?.botId || !rejecting) && (canApprove || canReject) && (
          <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap justify-end gap-2 border-t border-line bg-panel/95 px-4 py-3 shadow-float backdrop-blur-sm sm:-mx-5 sm:px-5">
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
              <>
                <Button
                  ref={keepBranchButton}
                  disabled={action.pending}
                  onClick={() => void approve("keep_branch")}
                >
                  {t("review.keepBranch")}
                </Button>
                <Button
                  ref={approveButton}
                  variant="primary"
                  disabled={action.pending}
                  onClick={() => void approve("squash")}
                >
                  {t(mergeFailed ? "review.retryMerge" : "review.approve")}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <Dialog
        returnFocus={approvalTrigger}
        open={confirmOpen}
        title={t("review.truncatedTitle")}
        description={t("review.truncatedBody")}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setConfirmation(null)}>{t("review.cancel")}</Button>
          <Button
            variant="primary"
            disabled={action.pending}
            onClick={() => {
              if (confirmation) void approve(confirmation.mode, true);
            }}
          >
            {t(
              confirmation?.mode === "keep_branch"
                ? "review.keepBranch"
                : mergeFailed
                  ? "review.confirmRetry"
                  : "review.confirm",
            )}
          </Button>
        </div>
      </Dialog>
      {!run?.botId && (
        <Dialog
          returnFocus={rejectButton}
          open={canReject && rejecting}
          title={t("review.reject")}
          onOpenChange={(open) => {
            if (!action.pending) setRejecting(open);
          }}
        >
          {rejectForm}
        </Dialog>
      )}
    </Panel>
  );
}
