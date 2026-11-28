import type { RunStatus as Status } from "@kipivo/protocol";
import { Badge, useCopy } from "./ui";

export function RunStatus({ status }: { status: Status }) {
  const t = useCopy();
  const tone =
    status === "failed"
      ? "danger"
      : status === "merged"
        ? "positive"
        : status === "awaiting_review"
          ? "warning"
          : status === "running"
            ? "accent"
            : "muted";
  return <Badge label={t(`status.${status}`)} tone={tone} />;
}
