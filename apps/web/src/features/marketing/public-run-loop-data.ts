import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";

export type PublicLoopStepId = "plan" | "worktree" | "checks" | "review";

export type PublicLoopStep = {
  id: PublicLoopStepId;
  label: string;
  executor: string;
  summary: string;
  duration: string;
  runs: number;
  status: "done" | "running";
};

export type PublicLoopBack = {
  id: string;
  from: PublicLoopStepId;
  to: PublicLoopStepId;
  label: string;
  count: number;
  reason: string;
  fromX: number;
  toX: number;
  arcY: number;
  pillLeftPercent: number;
};

export type PublicLoopArtifact = {
  id: string;
  step: PublicLoopStepId;
  title: string;
  kindLabel: string;
  kind: "diff" | "log" | "review";
  lines: readonly { text: string; tone?: "add" | "remove" | "ok" | "muted" }[];
  meta: string;
};

export function buildPublicRunLoopData(locale: Locale) {
  const copy = (message: typeof m.publicLoopLabel) => message({}, { locale });

  const steps: readonly PublicLoopStep[] = [
    {
      id: "plan",
      label: copy(m.publicLoopStepPlan),
      executor: "codex · plan",
      summary: copy(m.publicLoopStepPlanSummary),
      duration: "12s",
      runs: 1,
      status: "done",
    },
    {
      id: "worktree",
      label: copy(m.publicLoopStepWorktree),
      executor: "codex · worktree",
      summary: copy(m.publicLoopStepWorktreeSummary),
      duration: "34s",
      runs: 3,
      status: "done",
    },
    {
      id: "checks",
      label: copy(m.publicLoopStepChecks),
      executor: ".kipivo.toml",
      summary: copy(m.publicLoopStepChecksSummary),
      duration: "21s",
      runs: 2,
      status: "done",
    },
    {
      id: "review",
      label: copy(m.publicLoopStepReview),
      executor: "AI + Human",
      summary: copy(m.publicLoopStepReviewSummary),
      duration: "11s",
      runs: 2,
      status: "running",
    },
  ];

  // Four equal columns in a 1000px viewBox place column centers at 125, 375, 625, 875.
  const loops: readonly PublicLoopBack[] = [
    {
      id: "checks->worktree",
      from: "checks",
      to: "worktree",
      label: copy(m.publicLoopBackChecks),
      count: 1,
      reason: copy(m.publicLoopBackChecksReason),
      fromX: 625,
      toX: 392,
      arcY: 36,
      pillLeftPercent: 50.85,
    },
    {
      id: "review->worktree",
      from: "review",
      to: "worktree",
      label: copy(m.publicLoopBackReview),
      count: 1,
      reason: copy(m.publicLoopBackReviewReason),
      fromX: 875,
      toX: 358,
      arcY: 78,
      pillLeftPercent: 61.65,
    },
  ];

  const artifacts: readonly PublicLoopArtifact[] = [
    {
      id: "diff",
      step: "worktree",
      title: copy(m.publicLoopArtifactDiff),
      kindLabel: copy(m.publicLoopArtifactKindDiff),
      kind: "diff",
      meta: "+6 −2 · apps/api/src/auth.ts",
      lines: [
        { text: "- if (session.expiresAt < now)", tone: "remove" },
        { text: "+ if (!session.userId || isExpired(session, now))", tone: "add" },
        { text: "+   return revokeExpiredSession(tx, session.id);", tone: "add" },
      ],
    },
    {
      id: "checks",
      step: "checks",
      title: copy(m.publicLoopArtifactChecks),
      kindLabel: copy(m.publicLoopArtifactKindLog),
      kind: "log",
      meta: "base_sha · 21s",
      lines: [
        { text: "✓ oxlint 0 errors, 0 warnings", tone: "ok" },
        { text: "✓ tsc --noEmit (15 packages)", tone: "ok" },
        { text: "✓ auth-session.test.ts 18/18 passed", tone: "ok" },
      ],
    },
    {
      id: "review",
      step: "review",
      title: copy(m.publicLoopArtifactReview),
      kindLabel: copy(m.publicLoopArtifactKindReview),
      kind: "review",
      meta: copy(m.publicLoopArtifactReviewMeta),
      lines: [
        { text: copy(m.publicLoopArtifactReviewLine1), tone: "ok" },
        { text: copy(m.publicLoopArtifactReviewLine2), tone: "ok" },
        { text: copy(m.publicLoopArtifactReviewLine3), tone: "muted" },
      ],
    },
  ];

  return { steps, loops, artifacts };
}
