import { useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { cn, uiButton } from "@kipivo/ui";
import { CalendarClock } from "@kipivo/ui/icons";
import { PendingSchedule, ScheduleEditor } from "../schedules/schedule-editor";
import { useChatSchedule, type ChatScheduleContext } from "../schedules/useChatSchedule";
import { AddressPicker } from "./address-picker";
import {
  isAddressed,
  conversationAddress,
  setConversationMode,
  pasteConversationID,
} from "./conversation-address";
import { ConversationPreviewCard } from "./conversation-preview";
import { useConversationPreview } from "./useConversationPreview";
import type { ConversationSummary } from "./types";
import type { Attachment, BotView, IntentModel } from "../../mygo.gen";
import { SkillPicker, type CommandPicker } from "../skills/skill-picker";

interface MessageComposerProps {
  schedule: ChatScheduleContext;
  chatModel?: IntentModel;
  bot: string;
  bots: BotView[];
  conversations: ConversationSummary[];
  current: string;
  controls?: ReactNode;
  draft: string;
  busy: boolean;
  activeRunId: string | null;
  attachments: Attachment[];
  onDraftChange: (value: string) => void;
  onSend: (scheduleTimezone?: string) => void;
  onCancel: () => void;
  onAttachFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onDeleteAttachment: (attachmentId: string) => void;
}

export function MessageComposer({
  schedule,
  chatModel,
  bot,
  bots,
  conversations,
  current,
  controls,
  draft,
  busy,
  activeRunId,
  attachments,
  onDraftChange,
  onSend,
  onCancel,
  onAttachFile,
  onDeleteAttachment,
}: MessageComposerProps) {
  const intentModel = chatModel && (schedule.router ?? chatModel);
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<string | null>(null);
  const address = useRef<CommandPicker>(null);
  const picker = useRef<CommandPicker>(null);
  // Don't submit a restored draft or reuse an edit after a model switch.
  const [edited, setEdited] = useState<IntentModel & { draft: string }>();
  const [composing, setComposing] = useState(false);
  function change(value: string) {
    setEdited(intentModel && isAddressed(value) ? { ...intentModel, draft: value } : undefined);
    onDraftChange(value);
  }
  const target = conversationAddress(draft);
  const result = useConversationPreview(current, target?.id);
  const timing = useChatSchedule(
    schedule,
    bot,
    current,
    draft,
    chatModel,
    busy || !!activeRunId,
    attachments.map((a) => a.id).join(","),
    onSend,
  );
  function closeTiming() {
    timing.dismiss();
    input.current?.focus();
  }
  const canSend =
    !busy &&
    !composing &&
    !timing.loading &&
    !timing.edit &&
    !!draft.trim() &&
    (!target ||
      (!!target.task &&
        !!target.mode &&
        !!result.preview &&
        !result.preview.busy &&
        (target.mode !== "#" || (!!result.preview.excerpt && !target.hasOtherQuote))));
  // Place the caret when React commits an address edit. Waiting for the next
  // frame can collapse a selection the user has already made in the new text.
  useLayoutEffect(() => {
    const value = pendingCaret.current;
    if (value === null) return;
    pendingCaret.current = null;
    const node = input.current;
    if (node?.value === value && document.activeElement === node)
      node.setSelectionRange(value.length, value.length);
  });
  function update(value: string) {
    pendingCaret.current = value;
    change(value);
    input.current?.focus();
  }
  return (
    <>
      <PendingSchedule receipt={timing.receipt} inspect={() => schedule.settings("定时")} />
      {timing.error && (
        <p role="alert" className="py-2 text-xs text-accent">
          {timing.error}
        </p>
      )}
      {timing.loading && (
        <div className="flex items-center justify-between gap-2 py-2 text-xs text-secondary">
          <output>{timing.loading}</output>
          <button type="button" className={uiButton.secondary} onClick={closeTiming}>
            取消
          </button>
        </div>
      )}
      {timing.web && (
        <fieldset
          aria-label="实时查询"
          className="flex min-w-0 flex-wrap items-center gap-2 border-b border-line py-2 text-xs"
        >
          <p className="min-w-0 flex-1 basis-44 text-secondary">
            {schedule.webReady
              ? "联网已开启，可以继续发送。"
              : "这个问题需要最新资料。请先开启联网或切换模型。"}
          </p>
          <button type="button" className={uiButton.secondary} onClick={closeTiming}>
            取消
          </button>
          {!schedule.webReady && schedule.modelReady && (
            <button type="button" className={uiButton.secondary} onClick={timing.chat}>
              仍然发送
            </button>
          )}
          <button type="button" className={uiButton.primary} onClick={() => void timing.send()}>
            {schedule.webReady ? "继续发送" : "设置联网"}
          </button>
        </fieldset>
      )}
      {timing.edit && (
        <ScheduleEditor
          key={
            timing.edit.request.source?.proposalId ??
            JSON.stringify([chatModel?.providerId, chatModel?.modelId])
          }
          initial={timing.edit}
          scope={timing.scope}
          model={chatModel}
          settings={schedule.settings}
          switchModel={timing.switchModel}
          beforeConfirm={timing.beforeConfirm}
          accepted={() => {
            timing.accepted();
            input.current?.focus();
          }}
          close={closeTiming}
          sendChat={!timing.native && draft.trim() ? timing.chat : undefined}
          attachments={!!attachments.length}
          unknown={timing.receipt.refresh}
        />
      )}
      {!isAddressed(draft) && (
        <SkillPicker ref={picker} key={bot} draft={draft} bot={bot} select={onDraftChange} />
      )}
      {!timing.edit && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <label className="cursor-pointer rounded-lg border border-line px-2 py-0.5 text-[11px] text-secondary hover:text-ink">
            ＋ 附件
            <input
              type="file"
              accept=".txt,.md,.json,.csv,.ts,.tsx,.go,.py,.js"
              disabled={busy}
              onChange={onAttachFile}
              className="hidden"
            />
          </label>
          <AddressPicker
            ref={address}
            key={current}
            bot={bot}
            bots={bots}
            conversations={conversations}
            current={current}
            draft={draft}
            disabled={busy || !!activeRunId}
            select={update}
          />
          {timing.plain && !timing.loading && !timing.edit && (
            <button
              type="button"
              aria-label="手动设置定时任务"
              title="手动设置定时任务"
              disabled={busy || composing || !!activeRunId || !!timing.receipt.unknown}
              className={cn(
                uiButton.secondary,
                "gap-1 px-2 py-0.5 text-[11px] text-secondary hover:text-ink",
              )}
              onClick={timing.openEditor}
            >
              <CalendarClock size={13} />
              定时
            </button>
          )}
          {attachments.map((att) => (
            <span
              key={att.id}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-hover px-2 py-0.5 text-[11px] text-ink"
            >
              <span className="max-w-32 truncate">{att.name}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`移除附件 ${att.name}`}
                onClick={() => onDeleteAttachment(att.id)}
                className="text-secondary hover:text-ink"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {target && (
        <ConversationPreviewCard
          address={target}
          current={current}
          model={
            !composing &&
            edited?.draft === draft &&
            edited.providerId === intentModel?.providerId &&
            edited.modelId === intentModel.modelId
              ? intentModel
              : undefined
          }
          result={result}
          disabled={busy || !!activeRunId}
          choose={(mode) => update(setConversationMode(draft, target, mode))}
        />
      )}
      <div className="flex items-end gap-2 pt-1">
        <textarea
          ref={input}
          rows={timing.edit ? 1 : 2}
          value={draft}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => change(event.target.value)}
          onPaste={(event) => {
            const { selectionStart, selectionEnd } = event.currentTarget;
            const value = pasteConversationID(
              draft,
              selectionStart,
              selectionEnd,
              event.clipboardData.getData("text/plain"),
            );
            if (value === null) return;
            event.preventDefault();
            update(value);
          }}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
              return;
            if (
              !event.shiftKey &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              (address.current?.handle(event.key) || picker.current?.handle(event.key))
            ) {
              event.preventDefault();
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !busy && !activeRunId) {
              event.preventDefault();
              if (canSend) void timing.send();
            }
          }}
          placeholder="输入消息，@ 发给 Bot 或会话，# 引用会话"
          aria-label="消息输入框"
          className="min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-sm leading-6 text-ink outline-none"
        />
        {!timing.edit &&
          (activeRunId ? (
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="shrink-0 rounded-xl border border-line bg-hover px-3 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              disabled={!canSend}
              title={
                timing.canPropose
                  ? "在本轮对话中识别定时请求，确认后才会创建任务。"
                  : timing.plain && intentModel
                    ? "发送前仅用消息文字、时间和时区识别意图，最多额外调用一次模型，可能产生费用。"
                    : undefined
              }
              onClick={() => void timing.send()}
              className="shrink-0 rounded-xl bg-ink px-3 py-2 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
            >
              发送
            </button>
          ))}
      </div>
      {!timing.edit && controls}
    </>
  );
}
