import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { DeliveryMode, RunStatus as Status } from "@kipivo/protocol";
import { Badge } from "./ui";

export const statusLabels = {
  queued: m.statusQueued,
  dispatching: m.statusDispatching,
  running: m.statusRunning,
  cancelling: m.statusCancelling,
  awaiting_review: m.statusAwaitingReview,
  merging: m.statusMerging,
  merged: m.statusMerged,
  completed: m.statusCompleted,
  rejected: m.statusRejected,
  failed: m.statusFailed,
  cancelled: m.statusCancelled,
} satisfies Record<Status, typeof m.statusQueued>;

export function RunStatus({
  status,
  deliveryMode,
}: {
  status: Status;
  deliveryMode?: DeliveryMode;
}) {
  const { t } = useLocale();
  const tone =
    status === "failed"
      ? "danger"
      : status === "merged" || status === "completed"
        ? "positive"
        : status === "awaiting_review"
          ? "warning"
          : status === "running" || status === "dispatching" || status === "merging"
            ? "info"
            : "muted";
  const label =
    status === "completed"
      ? deliveryMode === "keep_branch"
        ? m.reviewBranchKept
        : m.reviewNoChangesCompleted
      : statusLabels[status];
  return <Badge label={t(label)} tone={tone} />;
}
