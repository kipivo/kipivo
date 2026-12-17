import { useEffect, useState } from "react";
import { toast } from "@kipivo/ui/toast";
import { readOnMount } from "../../lib/read-on-mount";
import { Schedules, type ScheduleSource } from "../../mygo.gen";
import type { ScheduleEdit } from "./schedule-editor";

// A Pi proposal belongs to the accepted turn. Changes to the unsent draft
// or to the selected model must not redirect or erase that pending review.
export function useChatProposal(
  conversationId: string,
  botId: string,
  selectionRevision: number,
  proposalId: string | undefined,
) {
  const [loaded, setLoaded] = useState<ScheduleEdit>();
  const [closed, setClosed] = useState<string>();
  const active = proposalId && closed !== proposalId ? proposalId : undefined;
  useEffect(() => {
    if (!active) return;
    const source: ScheduleSource = {
      conversationId,
      selectionRevision,
      proposalId: active,
      draft: "",
    };
    return readOnMount(
      async (signal) => {
        const { proposal } = await Schedules.query.with({ signal })({ proposal: source });
        if (!proposal) throw Error("Missing proposal");
        return proposal;
      },
      (proposal) => setLoaded({ request: { operation: "create", source, botId }, proposal }),
      () => {
        setClosed(active);
        toast.error("无法读取定时草案，请检查当前分支或重新设置。");
      },
    );
  }, [active, conversationId, botId, selectionRevision]);

  const source = loaded?.request.source;
  const edit =
    active &&
    source?.proposalId === active &&
    source.conversationId === conversationId &&
    source.selectionRevision === selectionRevision &&
    loaded?.request.botId === botId
      ? loaded
      : undefined;

  function dismiss() {
    if (!active) return;
    setClosed(active);
    void Schedules.invoke({
      dismiss: { conversationId, selectionRevision, proposalId: active, draft: "" },
    }).catch(() => toast.error("草案未能关闭，重新打开会话时可能再次显示。"));
  }
  return {
    edit,
    loading: !!active && !edit,
    dismiss,
    accepted: () => setClosed(active),
  };
}
