import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { isAddressed } from "../chat/conversation-address";
import { pendingKey, resolveSchedule } from "./bridge";
import { emptySchedule, localZone, type ScheduleModel } from "./schedule";
import type { ScheduleEdit, ScheduleSettings } from "./schedule-editor";
import { useScheduleReceipt } from "./useScheduleReceipt";

export interface ChatScheduleContext {
  workspaceId: string;
  selectionRevision: number;
  draftVersion: number;
  editing: boolean;
  modelReady: boolean;
  settings: ScheduleSettings;
  flush: (id: string, text: string) => Promise<boolean>;
  accepted: (id: string, text: string) => void;
}

type Decision = { key: object; loading?: string; edit?: ScheduleEdit };

// Only a user submission can start recognition. Identity changes discard
// the response even when the user edits back to an identical draft.
export function useChatSchedule(
  context: ChatScheduleContext,
  botId: string,
  conversationId: string,
  draft: string,
  model: ScheduleModel | undefined,
  unavailable: boolean,
  attachmentIds: string,
  onSend: () => void,
) {
  const { workspaceId, selectionRevision, draftVersion, editing, modelReady, settings } = context;
  const scope = pendingKey(workspaceId, conversationId);
  const receipt = useScheduleReceipt(scope);
  const providerId = model?.providerId;
  const modelId = model?.modelId;
  const key = useMemo(
    () => ({
      scope,
      botId,
      draft,
      draftVersion,
      selectionRevision,
      providerId,
      modelId,
      modelReady,
      editing,
      unavailable,
      attachmentIds,
    }),
    [
      scope,
      botId,
      draft,
      draftVersion,
      selectionRevision,
      providerId,
      modelId,
      modelReady,
      editing,
      unavailable,
      attachmentIds,
    ],
  );
  const pending = useRef<AbortController | null>(null);
  const [decision, setDecision] = useState<Decision>();
  const current = decision?.key === key ? decision : undefined;
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [key],
  );

  const plain = !editing && !isAddressed(draft) && !draft.trimStart().startsWith("/");
  const translate = !!model && !!draft.trim();
  function dismiss() {
    pending.current?.abort();
    pending.current = null;
    setDecision(undefined);
  }
  function chat() {
    dismiss();
    if (modelReady) onSend();
    else settings("模型");
  }
  const allowTranslation =
    translate &&
    current?.edit?.proposal?.route === "clarify" &&
    current.edit.proposal.issue !== "translation_unclear" &&
    !receipt.unknown;
  async function start(explicit = false) {
    if (unavailable || pending.current || (current && !(explicit && allowTranslation))) return;
    if (!plain || !isMyGo()) {
      if (!explicit) chat();
      return;
    }
    const source = { conversationId, selectionRevision, draft };
    const timezone = localZone();
    // Keep a local fallback for missing or failed proposals. The model only
    // receives the original source, never a partially edited form.
    const request = {
      operation: "create",
      botId,
      source,
      form: { ...emptySchedule(timezone), text: draft },
    };
    if (explicit && !draft.trim()) {
      setDecision({ key, edit: { request } });
      return;
    }
    const paid = explicit && translate;
    const controller = new AbortController();
    pending.current = controller;
    setDecision({
      key,
      loading: paid ? "正在用模型识别定时意图，最多调用两次…" : "正在本机检查时间…",
    });
    try {
      const proposal = await resolveSchedule(
        { source, botId, timezone, providerId, modelId },
        paid,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (proposal.route === "chat") {
        if (!explicit) chat();
        else setDecision({ key, edit: { request } });
        return;
      }
      setDecision({ key, edit: { request, proposal } });
    } catch {
      if (controller.signal.aborted) return;
      setDecision({
        key,
        edit: {
          request,
          proposal: {
            operation: "create",
            route: "clarify",
            slots: 0,
            issue: paid ? "translation_unavailable" : "resolve_failed",
          },
        },
      });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }
  return {
    scope,
    receipt,
    plain,
    translate,
    translateDraft: allowTranslation ? () => void start(true) : undefined,
    loading: current?.loading,
    edit: current?.edit,
    dismiss,
    chat,
    start,
    beforeConfirm: () => context.flush(conversationId, draft),
    accepted: () => {
      context.accepted(conversationId, draft);
      dismiss();
    },
  };
}
