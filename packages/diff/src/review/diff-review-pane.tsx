import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { KipivoClient } from "@kipivo/client/react";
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
import { Badge, Button, Dialog, useToast } from "@kipivo/ui";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AttachmentList } from "../attachments";
import { useRenderHost } from "../render-host";
import { Panel, RunBadge, useAction } from "../shared";
import { AiReview } from "./ai-review";
import {
  Checks,
  HeadCommitBar,
  RejectForm,
  ReviewActionBar,
  TruncatedApprovalDialog,
} from "./review-actions";
import {
  ReviewCommentEditor,
  ReviewCommentList,
  selectLine,
  type CommentDraft,
  type CommentSelection,
  type ReviewCommentRecord,
} from "./review-comments";
import { CheckpointRestore, CompletedRun } from "./run-delivery";
import { UnifiedDiff } from "./unified-diff";
import { VisualPreview } from "./visual-preview";

type Run = RpcOutput["runs"]["get"];
type Artifact = RpcOutput["runs"]["listArtifacts"][number];
const emptyArtifacts: readonly Artifact[] = [];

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
  const { locale, t } = useLocale();
  const host = useRenderHost();
  const toast = useToast();
  const action = useAction();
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
  const mergeTitle = t(m.reviewMergeFailed);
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
        toast({ title: t(m.reviewApproved) });
      } catch (error) {
        toast({
          kind: "error",
          title: t(m.reviewApproveFailed),
          description: actionErrorMessage(error, locale),
        });
        throw error;
      }
    });
  }

  function submitReject() {
    if (!canSendBack || !run || !onReject) return;
    void action
      .perform(async () => {
        try {
          await onReject({
            runId: run.id,
            ...(parsedFeedback.success && { feedback: parsedFeedback.data }),
            inlineComments: drafts.map(({ key: _key, ...comment }) => comment),
          });
          toast({ title: t(m.reviewRejected) });
        } catch (error) {
          toast({
            kind: "error",
            title: t(m.reviewRejectFailed),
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
  }

  const rejectForm = canReject && (
    <RejectForm
      feedback={feedback}
      onFeedbackChange={setFeedback}
      pending={action.pending}
      canSendBack={canSendBack}
      error={action.error}
      onSubmit={submitReject}
      onCancel={() => {
        action.clearError();
        setRejecting(false);
      }}
    />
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
      title={t(m.reviewTitle)}
      aside={
        run?.status === "completed" ? (
          <Badge tone="positive">
            {t(
              run.deliveryMode === "keep_branch" ? m.reviewBranchKept : m.reviewNoChangesCompleted,
            )}
          </Badge>
        ) : (
          run && <RunBadge status={run.status} />
        )
      }
    >
      <div
        className="grid min-w-0 grid-cols-1 gap-4 p-4 sm:p-5"
        tabIndex={0}
        onKeyDown={shortcut}
        aria-keyshortcuts="J K C A R"
        aria-label={t(m.reviewKeyboard)}
      >
        {(diff || checks || canReject) && <Checks artifact={checks} />}
        <AiReview content={preReview?.content} />
        {preview && files && <VisualPreview content={preview.content} files={files} />}
        {run?.status === "completed" && <CompletedRun run={run} onFollowUp={onFollowUp} />}
        {headSha && (
          <HeadCommitBar
            headSha={headSha}
            pending={action.pending}
            onCopy={
              host.copyText
                ? () =>
                    void action.perform(async () => {
                      try {
                        await host.copyText?.(headSha);
                        toast({ title: t(m.reviewCopied) });
                      } catch {
                        toast({ kind: "error", title: t(m.reviewCopyFailed) });
                      }
                    })
                : undefined
            }
          />
        )}
        {mergeMessage && (
          <p
            role="status"
            className="rounded-control border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive"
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
            {t(m.reviewResolveConflict)}
          </Button>
        )}
        {diff?.truncated && (
          <div className="rounded-control border border-warning/30 bg-warning-soft p-3 text-sm text-warning">
            <p className="font-semibold">{t(m.reviewTruncatedTitle)}</p>
            <p className="mt-1">{t(m.reviewTruncatedBody)}</p>
          </div>
        )}
        {diff?.content.trim() ? (
          <div className="min-w-0 rounded-panel border border-border bg-card">
            <h3 className="rounded-t-panel border-b border-sidebar-border bg-sidebar px-4 py-2.5 text-xs font-semibold text-sidebar-foreground">
              {t(m.reviewDiff)}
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
        ) : run?.status === "completed" && run.summary ? null : (
          <p className="text-sm text-muted-foreground">{t(m.reviewEmpty)}</p>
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
          <p role="alert" className="text-sm text-destructive">
            {actionErrorMessage(action.error, locale)}
          </p>
        )}
        {run?.botId && rejecting && rejectForm}
        {(!run?.botId || !rejecting) && (canApprove || canReject) && (
          <ReviewActionBar
            canApprove={canApprove}
            canReject={canReject}
            pending={action.pending}
            mergeFailed={mergeFailed}
            rejectButtonRef={rejectButton}
            keepBranchButtonRef={keepBranchButton}
            approveButtonRef={approveButton}
            onStartReject={() => {
              action.clearError();
              setRejecting(true);
            }}
            onApprove={(mode) => void approve(mode)}
          />
        )}
      </div>
      <TruncatedApprovalDialog
        open={confirmOpen}
        mode={confirmation?.mode}
        mergeFailed={mergeFailed}
        pending={action.pending}
        returnFocus={approvalTrigger}
        onClose={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) void approve(confirmation.mode, true);
        }}
      />
      {!run?.botId && (
        <Dialog
          returnFocus={rejectButton}
          open={canReject && rejecting}
          title={t(m.reviewReject)}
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
