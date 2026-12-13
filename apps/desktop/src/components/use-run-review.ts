import { useState, useMemo, useEffect } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { DiffReviewCommentSubmission } from "@kipivo/features/cockpit/web";
import { parseUnifiedDiff } from "@kipivo/features/diff";
import type { Checkpoint, MergeStrategy, ReviewComment, Run } from "@kipivo/protocol/domain";
import type { CockpitCommandContext } from "./use-run-commands";

export function useRunReview({
  client,
  connected,
  activeWorkspaceId,
  activeRunId,
  setStatusBanner,
  appendRunMessage,
  syncWorkspaceState,
  runs,
}: CockpitCommandContext & { runs: Run[] }) {
  const t = useTranslations();
  const [reviewComments, setReviewComments] = useState<ReviewComment[]>([]);
  const [review, setReview] = useState<{
    runId: string;
    digest?: string;
    expectedHeadSha?: string;
    diff: string;
    source: string;
  } | null>(null);
  const liveDiffText = review?.runId === activeRunId ? review.diff : null;
  const [reviewFailed, setReviewFailed] = useState(false);
  const parsedDiff = useMemo(() => parseUnifiedDiff(liveDiffText ?? ""), [liveDiffText]);
  useEffect(() => {
    let stale = false;
    setReviewComments([]);
    setReview(null);
    setReviewFailed(false);
    if (!runs.some((r) => r.id === activeRunId)) return;
    void Promise.all([
      client.rpc.reviews.list({ runId: activeRunId }),
      client.rpc.runs.diff({ runId: activeRunId }),
    ])
      .then(([comments, diff]) => {
        if (stale) return;
        setReviewComments(comments);
        setReview(diff);
      })
      .catch(() => {
        if (!stale) setReviewFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [client, runs, activeRunId]);
  async function handleSubmitReviewComment(submission: DiffReviewCommentSubmission) {
    if (!connected || !activeWorkspaceId) {
      const localComment: ReviewComment = {
        id: `rev_local_${Date.now()}`,
        workspaceId: activeWorkspaceId ?? "ws_preview",
        runId: activeRunId,
        file: submission.file,
        lineStart: submission.lineStart,
        lineEnd: submission.lineEnd,
        hunkHash: submission.hunkHash,
        body: submission.body,
        status: "open",
        authorDeviceId: "host-local-desktop",
        createdAt: new Date().toISOString(),
        version: 1,
      };
      setReviewComments((prev) => [...prev, localComment]);
      if (submission.steerRun) {
        appendRunMessage(
          activeRunId,
          `[Review Steer ${submission.file}:L${submission.lineStart}] ${submission.body}`,
        );
      }
      return;
    }

    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: {
        type: "review.comment.add",
        runId: activeRunId,
        file: submission.file,
        lineStart: submission.lineStart,
        lineEnd: submission.lineEnd,
        hunkHash: submission.hunkHash,
        body: submission.body,
        steerRun: submission.steerRun,
        steerMode: "queue",
      },
    });
    if (res.ok) {
      setStatusBanner(
        res.data.steered ? t("cockpit.steered", { run: activeRunId }) : t("cockpit.saved"),
      );
      await syncWorkspaceState(activeWorkspaceId);
    }
  }

  async function handleResolveReviewComment(comment: ReviewComment) {
    if (!connected || !activeWorkspaceId) {
      setReviewComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, status: "resolved" } : c)),
      );
      return;
    }
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: comment.version,
      body: { type: "review.comment.resolve", commentId: comment.id },
    });
    await syncWorkspaceState(activeWorkspaceId);
  }
  async function handleCheckpointFork(cp: Checkpoint) {
    if (!connected || !activeWorkspaceId) {
      setStatusBanner(t("cockpit.forkPreview", { label: cp.label, sha: cp.commitSha.slice(0, 8) }));
      return;
    }
    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "run.fork", parentRunId: cp.runId, checkpointId: cp.id },
    });
    if (res.ok) {
      setStatusBanner(t("cockpit.forked", { run: String(res.data.runId), label: cp.label }));
      await syncWorkspaceState(activeWorkspaceId);
    }
  }

  async function handleCheckpointRestore(cp: Checkpoint) {
    if (!connected || !activeWorkspaceId) return;
    setStatusBanner(t("cockpit.restoring"));
    const res = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: { type: "checkpoint.restore", runId: cp.runId, checkpointId: cp.id },
    });
    if (!res.ok) setStatusBanner(t("cockpit.restoreError"));
  }

  async function reviewAction(strategy?: MergeStrategy) {
    if (
      !activeWorkspaceId ||
      !review?.digest ||
      !review.expectedHeadSha ||
      review.runId !== activeRunId
    )
      return;
    const { digest, expectedHeadSha, runId } = review;
    const result = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      body: strategy
        ? { type: "merge.execute", runId, strategy, digest, expectedHeadSha }
        : { type: "check.run", runId, digest },
    });
    setStatusBanner(
      result.ok
        ? strategy
          ? t("cockpit.mergeRequested")
          : t("cockpit.checksRequested")
        : result.message,
    );
    await syncWorkspaceState(activeWorkspaceId);
  }

  return {
    review,
    reviewComments,
    reviewFailed,
    parsedDiff,
    handleSubmitReviewComment,
    handleResolveReviewComment,
    handleCheckpointFork,
    handleCheckpointRestore,
    reviewAction,
  };
}
