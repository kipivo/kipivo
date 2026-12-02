import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { consolePaths } from "../console-paths";
import { useHost } from "../host";
import { useConsole } from "./context";

type Approval = RpcOutput["bots"]["activity"]["approvals"][number];

function canQuickApprove(item: Approval): boolean {
  return (
    item.status === "pending" &&
    item.kind !== "human_takeover" &&
    item.kind !== "agent_question" &&
    !item.payload.questions?.length &&
    !item.payload.requiresTruncationConfirmation &&
    !item.payload.patchTruncated &&
    (item.kind !== "plan_review" || item.source === "terminal_hook")
  );
}

export function useWorkspaceApprovalActions(
  workspaceId: string,
  approvals: Approval[] | undefined,
) {
  const { client, navigation } = useConsole();
  const { terminalApprovalNotification } = useHost();
  const { t } = useLocale();
  const cache = useQueryClient();
  const activeApproval = useRef(false);
  const seen = useRef(new Map<string, string>());
  const inbox = consolePaths.activity(workspaceId);
  const title = t(m.approvalNotificationTitle);
  const body = t(m.approvalNotificationTerminal);
  const allowLabel = t(m.approvalQuickAllow);

  useEffect(() => {
    const decide = async (approvalId: string) => {
      if (activeApproval.current) return;
      activeApproval.current = true;
      try {
        await client.rpc.approvals.quickDecide({ approvalId, decision: "approve" });
      } catch {
        // The lease may have expired or another device may already have answered.
      } finally {
        activeApproval.current = false;
        await cache.invalidateQueries({
          queryKey: client.queries.botActivity(workspaceId).queryKey,
        });
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        (event.target instanceof Element &&
          event.target.closest("input,textarea,select,[contenteditable]")) ||
        document.querySelector("dialog[open]")
      )
        return;
      if (event.key === "1" || event.key === "2") {
        event.preventDefault();
        void navigation.navigate(event.key === "1" ? inbox : consolePaths.workspace(workspaceId));
      } else if (event.key === "Enter" && window.location.pathname.replace(/\/$/, "") === inbox) {
        const top = approvals?.[0];
        if (!top || !canQuickApprove(top)) return;
        event.preventDefault();
        void decide(top.id);
      }
    };
    window.addEventListener("keydown", onKey);
    if (terminalApprovalNotification) {
      for (const item of approvals ?? []) {
        if (
          item.source !== "terminal_hook" ||
          item.status !== "pending" ||
          seen.current.has(item.id)
        )
          continue;
        seen.current.set(item.id, workspaceId);
        if (seen.current.size > 100) {
          const oldest = seen.current.keys().next().value;
          if (oldest) seen.current.delete(oldest);
        }
        void terminalApprovalNotification({
          approvalId: item.id,
          title,
          body,
          approveLabel: canQuickApprove(item) ? allowLabel : undefined,
        })
          .then(async (action) => {
            if (action === "approve" && canQuickApprove(item)) await decide(item.id);
            if (action === "open") {
              await navigation.navigate(`${inbox}#approval-${item.id}`);
              document.getElementById(`approval-${item.id}`)?.scrollIntoView({ block: "center" });
            }
          })
          .catch(() => undefined);
      }
    }
    return () => window.removeEventListener("keydown", onKey);
  }, [
    allowLabel,
    approvals,
    body,
    cache,
    client,
    inbox,
    navigation,
    terminalApprovalNotification,
    title,
    workspaceId,
  ]);
}
