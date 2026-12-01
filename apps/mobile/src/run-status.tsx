import type { DeliveryMode, RunStatus as Status } from "@kipivo/protocol";
import { Badge, useCopy } from "./ui";

export function RunStatus({
  status,
  deliveryMode,
}: {
  status: Status;
  deliveryMode?: DeliveryMode;
}) {
  const t = useCopy();
  const tone =
    status === "failed"
      ? "danger"
      : status === "merged" || status === "completed"
        ? "positive"
        : status === "awaiting_review"
          ? "warning"
          : status === "running" || status === "dispatching" || status === "merging"
            ? "accent"
            : "muted";
  const label =
    status === "completed"
      ? deliveryMode === "keep_branch"
        ? "review.branchKept"
        : "review.noChangesCompleted"
      : (`status.${status}` as const);
  return <Badge label={t(label)} tone={tone} />;
}
