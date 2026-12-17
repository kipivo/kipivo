import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { formatAppError } from "../../lib/app-error";
import type { IntentModel, RunCapabilities, ScheduleForm } from "../../mygo.gen";
import { isAddressed } from "../chat/conversation-address";
import { canRequestTool, readRunCapabilities } from "../chat/run-capabilities";
import { pendingKey, resolveSchedule } from "./bridge";
import { emptySchedule, localZone, type ScheduleModel } from "./schedule";
import type { ScheduleEdit, ScheduleSettings } from "./schedule-editor";
import { useChatProposal } from "./useChatProposal";
import { useScheduleReceipt } from "./useScheduleReceipt";

export interface ChatScheduleContext {
  workspaceId: string;
  selectionRevision: number;
  draftVersion: number;
  editing: boolean;
  modelReady: boolean;
  capabilities?: RunCapabilities;
  proposalId?: string;
  router?: IntentModel;
  isSendRetry: () => boolean;
  webScope: string;
  tokenLimit?: number;
  settings: ScheduleSettings;
  flush: (id: string, text: string) => Promise<boolean>;
  accepted: (id: string, text: string) => void;
}

type Decision = {
  key: object;
  web?: boolean;
  loading?: string;
  error?: string;
  edit?: ScheduleEdit;
};

const maxProposalBytes = 16 * 1024;

function fitsProposal(text: string) {
  // One UTF-16 unit contributes at most three UTF-8 bytes.
  return (
    text.length * 3 <= maxProposalBytes ||
    (text.length <= maxProposalBytes && new TextEncoder().encode(text).length <= maxProposalBytes)
  );
}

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
  onSend: (scheduleTimezone?: string) => void,
) {
  const {
    workspaceId,
    selectionRevision,
    draftVersion,
    editing,
    modelReady,
    settings,
    webScope,
    tokenLimit,
  } = context;
  const scope = pendingKey(workspaceId, conversationId);
  const receipt = useScheduleReceipt(scope);
  const acceptedTurn = useChatProposal(
    conversationId,
    botId,
    selectionRevision,
    !editing && !receipt.unknown ? context.proposalId : undefined,
  );
  const providerId = model?.providerId;
  const modelId = model?.modelId;
  const router = model && context.router;
  const sourceKey = useMemo(
    () => ({
      scope,
      botId,
      draft,
      draftVersion,
      selectionRevision,
      tokenLimit,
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
      tokenLimit,
      editing,
      unavailable,
      attachmentIds,
    ],
  );
  const key = useMemo(
    () => ({ sourceKey, providerId, modelId, modelReady, webScope, router }),
    [sourceKey, providerId, modelId, modelReady, webScope, router],
  );
  const pending = useRef<AbortController | null>(null);
  const [decision, setDecision] = useState<Decision>();
  const current = decision?.key === key || decision?.key === sourceKey ? decision : undefined;
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [key],
  );

  const plain = !editing && !isAddressed(draft) && !draft.trimStart().startsWith("/");
  const submitted = draft.trim();
  const canPropose = plain && model && !submitted.includes("conv_") && fitsProposal(submitted);
  const webReady = !!model && canRequestTool(context.capabilities?.tools.webSearch);
  function dismiss() {
    acceptedTurn.dismiss();
    pending.current?.abort();
    pending.current = null;
    setDecision(undefined);
  }
  function chat(scheduleTimezone?: string) {
    dismiss();
    if (modelReady) onSend(scheduleTimezone);
    else settings("模型");
  }
  function draftRequest() {
    const source = { conversationId, selectionRevision, draft };
    const form = { ...emptySchedule(localZone()), text: draft };
    return { operation: "create", botId, source, form };
  }
  function openEditor() {
    if (!plain || unavailable || pending.current || receipt.unknown) return;
    setDecision({ key, edit: { request: draftRequest() } });
  }
  function switchModel(form: ScheduleForm) {
    // Carry editable fields across an explicit switch. Never carry a review ID.
    if (!acceptedTurn.edit)
      setDecision({ key: sourceKey, edit: { request: { ...draftRequest(), form } } });
    settings(form.requireSearch ? "联网" : "模型");
  }
  async function send() {
    if (
      unavailable ||
      pending.current ||
      current?.edit ||
      acceptedTurn.edit ||
      acceptedTurn.loading ||
      !submitted
    )
      return;
    if (current?.web) {
      if (webReady) chat();
      else settings("联网");
      return;
    }
    // A lost response may already have started a run. Reconcile it using
    // the original request ID without another classification or preview.
    if (!plain || !isMyGo() || context.isSendRetry()) {
      chat();
      return;
    }
    const request = draftRequest();
    const timezone = request.form.timezone;
    // A capable chat model makes the decision in its ordinary Pi turn.
    if (canPropose && context.capabilities?.proposals.schedule && timezone) {
      chat(timezone);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setDecision({
      key,
      loading: model ? "正在用模型识别消息意图…" : "正在本机检查时间…",
    });
    try {
      let routeModel = model;
      let capabilities = context.capabilities;
      // A fast Enter can beat the debounced capability read. Resolve it
      // locally before deciding whether to contact a separate intent model.
      if (model && !capabilities) {
        const result = await readRunCapabilities(
          { botId, ...model, scheduleTimezone: timezone },
          controller.signal,
        ).catch(() => undefined);
        if (controller.signal.aborted) return;
        capabilities = result?.capabilities;
        if (canPropose && capabilities?.proposals.schedule && timezone) {
          chat(timezone);
          return;
        }
        // A failed read grants no authority to send a draft to a router.
        // Keep offline reminders usable while the catalog is unavailable.
        if (!capabilities) routeModel = undefined;
      }
      const proposal = await resolveSchedule(
        {
          source: request.source,
          botId,
          timezone,
          ...(routeModel && { ...routeModel, router }),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        proposal.route === "chat" &&
        proposal.needsWeb &&
        !(model && canRequestTool(capabilities?.tools.webSearch))
      ) {
        setDecision({ key: sourceKey, web: true });
      } else if (proposal.route === "chat") chat();
      else setDecision({ key, edit: { request, proposal } });
    } catch (error) {
      // Provider failures already fall back in Go. A stale workspace or
      // broken bridge must not send a message into a different selection.
      if (controller.signal.aborted) return;
      setDecision({ key, error: formatAppError(error, "未能检查消息，草稿已保留。请重新发送。") });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }
  return {
    scope,
    receipt,
    plain,
    openEditor,
    switchModel,
    web: current?.web,
    webReady,
    error: current?.error,
    loading: acceptedTurn.loading ? "正在核对定时草案…" : current?.loading,
    edit: acceptedTurn.edit ?? current?.edit,
    native: !!acceptedTurn.edit,
    canPropose: canPropose && context.capabilities?.proposals.schedule,
    dismiss,
    chat: () => chat(),
    send,
    beforeConfirm: acceptedTurn.edit ? undefined : () => context.flush(conversationId, draft),
    accepted: acceptedTurn.edit
      ? acceptedTurn.accepted
      : () => {
          context.accepted(conversationId, draft);
          dismiss();
        },
  };
}
