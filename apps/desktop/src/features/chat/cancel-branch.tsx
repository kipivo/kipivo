import { chatClient } from "./bridge";
import { useState } from "react";
import type { ToolTimelineItem } from "./tool-timeline";

export function CancelBranch({ item }: { item: ToolTimelineItem }) {
  const [state, setState] = useState<"idle" | "stopping" | "failed">("idle");
  return (
    <button
      type="button"
      className="text-xs text-secondary hover:text-ink"
      disabled={state === "stopping"}
      onClick={() => {
        setState("stopping");
        void chatClient
          .invoke("branch.cancel", { runId: item.runId, callId: item.callId })
          .catch(() => setState("failed"));
      }}
    >
      {state === "failed" ? "重试停止" : state === "stopping" ? "正在停止" : "停止此任务"}
    </button>
  );
}
