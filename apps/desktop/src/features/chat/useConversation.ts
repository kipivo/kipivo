import { useState, useRef, useMemo } from "react";
import { formatAppError } from "../../lib/app-error";
import { useAttachments } from "./useAttachments";
import type { ComposerState, ResumeTaskInput, TaskAttemptMode } from "../../mygo.gen";
import { isNotFoundError, type ConversationClient } from "./bridge";
import { taskClient } from "../tasks/bridge";
import { useCleanup } from "./useCleanup";
import { useDrafts } from "./useDrafts";
import { prepareIntent, sameIntent } from "./intent";
import { applyRunEventsToTimeline } from "./tool-timeline";
import { useRunSubscription } from "./useRunSubscription";
import type { ConversationSnapshot, StartRunInput } from "./types";
import { useConversationList } from "../conversations/useConversationList";

type ReadingPosition = { top: number; follow: boolean; anchor?: string; offset?: number };

export function useConversation(
  gateway: ConversationClient,
  selectedBotId: string,
  selectBot: (id: string) => void,
  providerId: string,
  modelId: string,
) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selected, setSelected] = useState<ConversationSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{
    messageId: string;
    mode: "question" | "answer";
    text: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [resolvingCallId, setResolvingCallId] = useState<string | null>(null);

  const cleanup = useCleanup();
  const { state, items, reloadList, include, forget } = useConversationList(
    gateway,
    selected?.id,
    selected?.activeRun?.status,
    setErrorMessage,
    cleanup.setCount,
  );
  const drafts = useDrafts(setErrorMessage);
  const activeRunId = selected?.activeRun?.id ?? null;
  const selectedId = selected?.id ?? null;
  const { attachments, restoreAttachments, handleAttachFile, handleDeleteAttachment } =
    useAttachments(selectedId, setBusy, setErrorMessage, cleanup.setCount);
  const currentDraft = selectedId ? (drafts.drafts[selectedId] ?? "") : "";
  const [draftVersion, increment] = useState(0);
  const [webScope, setWebScope] = useState<"" | "search" | "web">("");
  const [nextBudget, setNextBudget] = useState<number>();
  const pending = useRef(new Map<string, StartRunInput>());
  const positions = useRef(new Map<string, ReadingPosition>());
  const lock = useRef(false);
  const openSeq = useRef(0);
  const toolTimeline = useMemo(
    () => applyRunEventsToTimeline([], selected?.toolEvents ?? []),
    [selected?.toolEvents],
  );
  useRunSubscription(gateway, selected, setSelected, setErrorMessage);
  function leave() {
    openSeq.current++;
    setNextBudget(undefined);
    setSelected(null);
    setEditing(null);
    setWebScope("");
  }
  function openSnapshot(snap: ConversationSnapshot, composer: ComposerState) {
    selectBot(snap.botId);
    setNextBudget(undefined);
    setEditing(null);
    setWebScope("");
    setSelected(snap);
    drafts.restore(snap.id, composer.draft);
    restoreAttachments(snap.id, composer.attachments);
  }
  async function handleCreate() {
    const seq = ++openSeq.current;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await gateway.createConversation({
        botId: selectedBotId || undefined,
        title: "新对话",
      });
      include(created.summary);
      if (seq === openSeq.current) openSnapshot(created.snapshot, created.composer);
    } catch (error) {
      if (seq === openSeq.current) setErrorMessage(formatAppError(error, "创建对话失败"));
    } finally {
      if (seq === openSeq.current) setBusy(false);
    }
  }

  async function handleOpen(id: string, messageId?: string) {
    const seq = ++openSeq.current;
    setBusy(true);
    setErrorMessage(null);
    try {
      const opened = await gateway.openConversation(id);
      let snap = opened.snapshot;
      if (seq !== openSeq.current) return false;
      if (messageId && !snap.selectedPath.some((m) => m.id === messageId)) {
        snap = await gateway.selectBranch({
          conversationId: id,
          targetMessageId: messageId,
          mode: "restore_subtree",
          expectedRevision: snap.selectionRevision,
        });
      }
      if (seq !== openSeq.current) return false;
      openSnapshot(snap, opened.composer);
      if (messageId)
        requestAnimationFrame(() => {
          const target = document.querySelector<HTMLElement>(
            '[data-message="' + CSS.escape(messageId) + '"]',
          );
          target?.scrollIntoView({ block: "center" });
          target?.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 500 });
        });
      return true;
    } catch (error) {
      if (seq !== openSeq.current) return;
      if (isNotFoundError(error)) {
        setSelected(null);

        reloadList();
        return;
      }
      setErrorMessage(formatAppError(error, "无法打开对话"));
    } finally {
      if (seq === openSeq.current) setBusy(false);
    }
  }
  async function handleResolveApproval(
    callId: string,
    choice: "allow_once" | "allow_run" | "deny",
    capabilities?: string[],
  ) {
    if (!activeRunId) return;
    setResolvingCallId(callId);
    setErrorMessage(null);
    try {
      await gateway.resolveToolApproval({
        runId: activeRunId,
        callId,
        choice,
        capabilities,
      });
    } catch (error) {
      setErrorMessage(formatAppError(error, "提交工具审批失败"));
    } finally {
      setResolvingCallId(null);
    }
  }

  // A request ID can already belong to a different intent or attempt mode.
  // A receipt may reconcile a lost reply, but cannot override a conflict.
  async function reconcileReceipt(id: string, requestId: string, cause: unknown) {
    if (String(cause).includes("REQUEST_CONFLICT")) throw cause;
    if (!(await gateway.acceptedRun?.(id, requestId))) throw cause;
  }

  async function submit(
    intent: StartRunInput["intent"],
    targetMessageId?: string,
    content?: string,
    override?: { providerId: string; modelId: string },
    options?: Pick<StartRunInput, "work" | "tokenLimit">,
  ) {
    if (lock.current || busy || !selected || activeRunId || !(override?.modelId ?? modelId))
      return false;
    const id = selected.id;
    const input = {
      intent,
      conversationId: id,
      expectedRevision: selected.selectionRevision,
      providerId: override?.providerId ?? providerId,
      modelId: override?.modelId ?? modelId,
      targetMessageId,
      content,
      webScope: options?.work ? ("" as const) : webScope,
      tokenLimit: intent === "send" && !options?.work ? nextBudget : undefined,
      ...options,
    };
    const previous = pending.current.get(id);
    if (previous && !sameIntent(previous, input)) {
      if (!window.confirm("上一请求尚未确认，可能已经执行。确定以新的内容或模型发起另一次请求？"))
        return false;
    }
    const request = prepareIntent(previous, input);
    pending.current.set(id, request);
    lock.current = true;
    setBusy(true);
    setErrorMessage(null);
    try {
      await drafts.flush();
      try {
        await gateway.startRun(request);
      } catch (error) {
        await reconcileReceipt(id, request.clientRequestId, error);
      }
      pending.current.delete(id);
      if (intent === "send" && content) drafts.accepted(id, content);
      if (intent === "send" && !options?.work) setNextBudget(undefined);
      setWebScope("");
      setEditing(null);
      setSelected(await gateway.getConversation(id));
      return true;
    } catch (cause) {
      try {
        const snap = await gateway.getConversation(id);
        setSelected(snap);
      } catch {
        /* Leave the draft intact when the bridge is offline. */
      }
      const detail = String(cause);
      if (detail.includes("bot.") && detail.includes("TOOL_DENIED")) {
        pending.current.delete(id);
        setErrorMessage(formatAppError(cause, "请检查接收方和引用会话。"));
        return false;
      }
      if (
        /STALE_SELECTION|RUN_BUSY|REQUEST_CONFLICT|UNSUPPORTED_CAPABILITY|PROVIDER_UNAVAILABLE|INVALID_CREDENTIALS|CONTEXT_OVERFLOW/.test(
          detail,
        )
      ) {
        pending.current.delete(id);
        setErrorMessage(
          /REQUEST_CONFLICT/.test(detail)
            ? "请求内容与已有记录冲突，请核对对话后重试。"
            : /STALE_SELECTION/.test(detail)
              ? "会话版本已更新，请检查后重新发送。"
              : /RUN_BUSY/.test(detail)
                ? "本对话正在生成，请等待完成。"
                : "未能发送，请检查模型配置和上下文限制。",
        );
        return false;
      }
      setErrorMessage(
        pending.current.has(id)
          ? "请求未确认，保留了输入。重试相同操作会复用请求编号。"
          : "已接收，暂时无法读取回答，请重新打开对话。",
      );
      return !pending.current.has(id);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function handleSend() {
    if (currentDraft.trim()) return submit("send", undefined, currentDraft.trim());
  }
  function handleRegenerate(target: string, selection?: { providerId: string; modelId: string }) {
    return submit("regenerate", target, undefined, selection);
  }
  async function handleCancel() {
    if (!activeRunId || !selected) return;
    setBusy(true);
    try {
      await gateway.cancelRun(activeRunId);
      const snap = await gateway.getConversation(selected.id);
      setSelected(snap);
    } catch (error) {
      setErrorMessage(formatAppError(error, "停止失败"));
    } finally {
      setBusy(false);
    }
  }

  // An accepted attempt outlives the review dialog. Follow its receipt even
  // after dismissal, but never apply its snapshot to a later selection.
  async function handleTaskAttempt(mode: TaskAttemptMode, input: ResumeTaskInput) {
    const id = input.source.conversationId;
    const follow = selected?.id === id;
    const seq = openSeq.current;
    try {
      await taskClient.submitAttempt(mode, input);
    } catch (error) {
      if (seq !== openSeq.current) return;
      await reconcileReceipt(id, input.clientRequestId, error);
    }
    if (seq !== openSeq.current) return;
    if (!follow) {
      void reloadList();
      return;
    }
    try {
      const snap = await gateway.getConversation(id);
      if (seq !== openSeq.current) return;
      setSelected((current) =>
        current?.id === snap.id && current.selectionRevision <= snap.selectionRevision
          ? snap
          : current,
      );
      void reloadList();
    } catch (error) {
      if (seq === openSeq.current)
        setErrorMessage(formatAppError(error, "任务已受理，请重新打开对话查看进度。"));
    }
  }
  async function handleSwitchSibling(
    targetMessageId: string,
    mode: "exact_endpoint" | "restore_subtree" = "restore_subtree",
  ) {
    if (!selected) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const snap = await gateway.selectBranch({
        conversationId: selected.id,
        targetMessageId,
        mode,
        expectedRevision: selected.selectionRevision,
      });
      setEditing(null);
      setSelected(snap);
    } catch (error) {
      setErrorMessage(formatAppError(error, "切换版本失败"));
    } finally {
      setBusy(false);
    }
  }
  async function handleSaveEdit() {
    if (!selected || !editing) return;
    const trimmed = editing.text.trim();
    if (!trimmed) return;

    if (editing.mode === "question") return submit("edit_send", editing.messageId, trimmed);
    setBusy(true);
    try {
      setSelected(
        await gateway.saveLocalAnswerEdit({
          conversationId: selected.id,
          messageId: editing.messageId,
          content: trimmed,
        }),
      );
      setEditing(null);
    } catch {
      setErrorMessage("保存修改失败");
    } finally {
      setBusy(false);
    }
  }
  async function handleClearLocalEdit(messageId: string) {
    if (!selected) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const snap = await gateway.saveLocalAnswerEdit({
        conversationId: selected.id,
        messageId,
        content: null,
      });
      setSelected(snap);
    } catch (error) {
      setErrorMessage(formatAppError(error, "恢复原文失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(messageId: string, text: string) {
    setErrorMessage(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(messageId);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === messageId ? null : prev));
      }, 1500);
    } catch {
      setErrorMessage("无法写入剪贴板");
    }
  }

  async function deleteIdle(ids: string[]) {
    await drafts.flush();
    const result = await gateway.bulkDeleteConversations({ conversationIds: ids });
    const deleted = new Set(result.deletedIds);
    for (const id of deleted) {
      drafts.remove(id);
      for (const key of positions.current.keys()) {
        if (key.startsWith(id + ".")) positions.current.delete(key);
      }
      pending.current.delete(id);
    }
    if (selected && deleted.has(selected.id)) leave();
    if (deleted.size) {
      forget(deleted);
      cleanup.setCount(result.pendingFiles ?? null);
    }
    return result;
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const item = items.find((item) => item.id === id);
      if (
        !item ||
        !window.confirm(
          "删除「" +
            item.title +
            "」的全部分支、草稿和不再使用的附件？关联的定时任务、执行记录和结果也会删除。导入的原始文件会保留。",
        )
      )
        return;
      const result = await deleteIdle([id]);
      if (result.skippedActiveIds.includes(id))
        setErrorMessage("对话正在执行，请先停止运行再删除。");
    } catch (error) {
      setErrorMessage(formatAppError(error, "删除对话失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleRename(id: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed) return false;
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await gateway.updateConversation({ conversationId: id, title: trimmed });
      setSelected((prev) => (prev && prev.id === id ? { ...prev, title: updated.title } : prev));
      await reloadList();
      return true;
    } catch (error) {
      setErrorMessage(formatAppError(error, "重命名对话失败"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePin(id: string, pinned: boolean): Promise<void> {
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await gateway.updateConversation({ conversationId: id, pinned });
      setSelected((prev) =>
        prev && prev.id === id ? { ...prev, pinnedAt: updated.pinnedAt ?? null } : prev,
      );
      await reloadList();
    } catch (error) {
      setErrorMessage(formatAppError(error, pinned ? "置顶对话失败" : "取消置顶失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkDelete(
    ids: string[],
  ): Promise<{ deletedIds: string[]; skippedActiveIds: string[] } | null> {
    if (ids.length === 0) return null;
    if (
      !window.confirm(
        `批量删除选中的 ${ids.length} 条对话及其分支、草稿和不再使用的附件？关联的定时任务、执行记录和结果也会删除。导入的原始文件会保留，运行中的对话将自动跳过。`,
      )
    ) {
      return null;
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      return await deleteIdle(ids);
    } catch (error) {
      setErrorMessage(formatAppError(error, "批量删除对话失败"));
      return null;
    } finally {
      setBusy(false);
    }
  }

  return {
    state,
    errorMessage,
    items,
    selected,
    busy,
    activeRunId,
    editing,
    setEditing,
    copiedId,
    positions,
    attachments,
    toolTimeline,
    resolvingCallId,
    cleanup,
    webScope,
    setWebScope,
    currentDraft,
    draftVersion,
    flushForSchedule: drafts.flushForSchedule,
    scheduled: drafts.scheduled,
    leave,
    handleCreate,
    handleOpen,
    handleDelete,
    handleRename,
    handleTogglePin,
    handleBulkDelete,
    handleAttachFile,
    handleDeleteAttachment,
    handleResolveApproval,
    handleSend,
    nextBudget,
    setNextBudget,
    handleWork: (prompt: string, options: Pick<StartRunInput, "work" | "tokenLimit">) =>
      submit("send", undefined, prompt, undefined, options),
    handleRegenerate,
    handleCancel,
    handleTaskAttempt,
    handleSwitchSibling,
    handleSaveEdit,
    handleClearLocalEdit,
    handleCopy,
    reloadList,
    changeDraft: (text: string) => {
      if (selectedId) {
        drafts.change(selectedId, text);
        increment((n) => n + 1);
      }
    },
  };
}
export type ConversationController = ReturnType<typeof useConversation>;
