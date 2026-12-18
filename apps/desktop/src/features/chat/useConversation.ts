import { useState, useRef, useMemo, useLayoutEffect } from "react";
import { formatAppError } from "../../lib/app-error";
import { useAttachments } from "./useAttachments";
import type { ComposerState, ResumeTaskInput, TaskAttemptMode } from "../../mygo.gen";
import { isNotFoundError, type ConversationClient } from "./bridge";
import { taskClient } from "../tasks/bridge";
import { useCleanup } from "./useCleanup";
import { useDrafts } from "./useDrafts";
import { prepareIntent, sameIntent } from "./intent";
import { createConversationSelection } from "./conversation-selection";
import { createRunSubmissions, submitWithReceipt } from "./run-submission";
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

  const [selection] = useState(() =>
    createConversationSelection(setBusy, setErrorMessage, setSelected),
  );
  useLayoutEffect(() => selection.mount(), [selection]);
  const [submissions] = useState(createRunSubmissions);
  const cleanup = useCleanup();
  const {
    state,
    items,
    reloadList,
    include,
    forget,
    error: listError,
  } = useConversationList(gateway, selected?.id, selected?.activeRun?.status, cleanup.setCount);
  const drafts = useDrafts(selection);
  const activeRunId = selected?.activeRun?.id ?? null;
  const selectedId = selected?.id ?? null;
  const { attachments, restoreAttachments, handleAttachFile, handleDeleteAttachment } =
    useAttachments(selectedId, selection, setErrorMessage, cleanup.setCount);
  const currentDraft = selectedId ? (drafts.drafts[selectedId] ?? "") : "";
  const [draftVersion, increment] = useState(0);
  const [webScope, setWebScope] = useState<"" | "search" | "web">("");
  const [nextBudget, setNextBudget] = useState<number>();
  const positions = useRef(new Map<string, ReadingPosition>());
  const toolTimeline = useMemo(
    () => applyRunEventsToTimeline([], selected?.toolEvents ?? []),
    [selected?.toolEvents],
  );
  const runError = useRunSubscription(gateway, selected, setSelected);
  function select(snapshot: ConversationSnapshot | null, keepOpening = false) {
    selection.select(snapshot, keepOpening);
    setNextBudget(undefined);
    setEditing(null);
    setWebScope("");
    setResolvingCallId(null);
    setCopiedId(null);
  }
  function leave() {
    select(null);
  }
  function openSnapshot(snap: ConversationSnapshot, composer: ComposerState) {
    selectBot(snap.botId);
    select(snap);
    drafts.restore(snap.id, composer.draft);
    restoreAttachments(snap.id, composer.attachments);
  }
  function handleCreate() {
    return selection.navigate("创建对话失败", async (view) => {
      const created = await gateway.createConversation({
        botId: selectedBotId || undefined,
        title: "新对话",
      });
      if (selection.live()) include(created.summary);
      if (view.current()) openSnapshot(created.snapshot, created.composer);
    });
  }

  function handleOpen(id: string, messageId?: string) {
    return selection.navigate("无法打开对话", async (view) => {
      try {
        // A rapid return to this thread must read after its pending admission.
        // Writes in other conversations never block navigation.
        await drafts.flush(id);
        if (!view.current()) return false;
        const opened = await gateway.openConversation(id);
        let snap = opened.snapshot;
        if (!view.current()) return false;
        if (messageId && !snap.selectedPath.some((m) => m.id === messageId)) {
          snap = await gateway.selectBranch({
            conversationId: id,
            targetMessageId: messageId,
            mode: "restore_subtree",
            expectedRevision: snap.selectionRevision,
          });
        }
        if (!view.current()) return false;
        openSnapshot(snap, opened.composer);
        if (messageId) {
          const openedView = selection.watch();
          requestAnimationFrame(() => {
            if (!openedView.current()) return;
            const target = document.querySelector<HTMLElement>(
              '[data-message="' + CSS.escape(messageId) + '"]',
            );
            target?.scrollIntoView({ block: "center" });
            target?.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 500 });
          });
        }
        return true;
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
        if (view.current()) {
          leave();
          reloadList();
        }
        return false;
      }
    });
  }
  async function handleResolveApproval(
    callId: string,
    choice: "allow_once" | "allow_run" | "deny",
    capabilities?: string[],
  ) {
    if (!activeRunId) return;
    const view = selection.watch();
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
      view.report(formatAppError(error, "提交工具审批失败"));
    } finally {
      if (view.current()) setResolvingCallId((prev) => (prev === callId ? null : prev));
    }
  }

  function requestInput(
    intent: StartRunInput["intent"],
    targetMessageId?: string,
    content?: string,
    override?: { providerId: string; modelId: string },
    options?: Pick<StartRunInput, "work" | "tokenLimit" | "scheduleTimezone">,
  ) {
    if (!selected) return;
    return {
      intent,
      conversationId: selected.id,
      expectedRevision: selected.selectionRevision,
      providerId: override?.providerId ?? providerId,
      modelId: override?.modelId ?? modelId,
      targetMessageId,
      content,
      webScope: options?.work ? ("" as const) : webScope,
      tokenLimit: intent === "send" && !options?.work ? nextBudget : undefined,
      ...options,
    };
  }
  async function submit(...args: Parameters<typeof requestInput>) {
    const input = requestInput(...args);
    if (busy || activeRunId || !input?.modelId) return false;
    const previous = submissions.previous(input.conversationId);
    if (previous && !sameIntent(previous, input)) {
      if (!window.confirm("上一请求尚未确认，可能已经执行。确定以新的内容或模型发起另一次请求？"))
        return false;
    }
    const request = prepareIntent(previous, input);
    return submissions.submit(gateway, selection, drafts, request, () => {
      if (input.intent === "send" && !input.work) setNextBudget(undefined);
      setWebScope("");
      setEditing(null);
    });
  }
  function isSendRetry() {
    const input = requestInput("send", undefined, currentDraft);
    const previous = input && submissions.previous(input.conversationId);
    return !!input && !!previous && sameIntent(previous, input);
  }
  function handleSend(scheduleTimezone?: string) {
    if (currentDraft.trim())
      return submit(
        "send",
        undefined,
        currentDraft.trim(),
        undefined,
        scheduleTimezone ? { scheduleTimezone } : undefined,
      );
  }
  function handleSuggestedStep(text: string) {
    const value = text.trim();
    if (value) return submit("send", undefined, value);
  }
  function handleRegenerate(target: string, selection?: { providerId: string; modelId: string }) {
    return submit("regenerate", target, undefined, selection);
  }
  async function handleCancel() {
    if (!activeRunId || !selected) return;
    await selection.run("停止失败", async (view) => {
      await gateway.cancelRun(activeRunId);
      if (view.current()) view.apply(await gateway.getConversation(selected.id), activeRunId);
    });
  }

  // An accepted attempt outlives the review dialog. Follow its receipt even
  // after dismissal, but never apply its snapshot to a later selection.
  async function handleTaskAttempt(mode: TaskAttemptMode, input: ResumeTaskInput) {
    const id = input.source.conversationId;
    const view = selection.watch();
    await submitWithReceipt(gateway, id, input.clientRequestId, view.current, () =>
      taskClient.submitAttempt(mode, input),
    );
    if (!view.current()) return;
    if (selected?.id !== id) {
      reloadList();
      return;
    }
    try {
      view.apply(await gateway.getConversation(id));
      if (view.current()) reloadList();
    } catch (error) {
      view.report(formatAppError(error, "任务已受理，请重新打开对话查看进度。"));
    }
  }
  async function handleSwitchSibling(
    targetMessageId: string,
    mode: "exact_endpoint" | "restore_subtree" = "restore_subtree",
  ) {
    if (!selected) return;
    await selection.run("切换版本失败", async (view) => {
      const snap = await gateway.selectBranch({
        conversationId: selected.id,
        targetMessageId,
        mode,
        expectedRevision: selected.selectionRevision,
      });
      if (view.current()) setEditing(null);
      view.apply(snap);
    });
  }
  async function saveAnswerEdit(messageId: string, content: string | null) {
    if (!selected) return;
    await selection.run(content === null ? "恢复原文失败" : "保存修改失败", async (view) => {
      const snap = await gateway.saveLocalAnswerEdit({
        conversationId: selected.id,
        messageId,
        content,
      });
      if (view.current() && content !== null) setEditing(null);
      view.apply(snap);
    });
  }
  async function handleSaveEdit() {
    if (!selected || !editing) return;
    const trimmed = editing.text.trim();
    if (!trimmed) return;
    if (editing.mode === "question") return submit("edit_send", editing.messageId, trimmed);
    return saveAnswerEdit(editing.messageId, trimmed);
  }
  function handleClearLocalEdit(messageId: string) {
    return saveAnswerEdit(messageId, null);
  }

  async function handleCopy(messageId: string, text: string) {
    const view = selection.watch();
    setErrorMessage(null);
    try {
      await navigator.clipboard.writeText(text);
      if (!view.current()) return;
      setCopiedId(messageId);
      window.setTimeout(() => {
        if (view.current()) setCopiedId((prev) => (prev === messageId ? null : prev));
      }, 1500);
    } catch {
      view.report("无法写入剪贴板");
    }
  }

  async function deleteIdle(ids: string[]) {
    await Promise.all(ids.map(drafts.flush));
    if (!selection.live()) return null;
    const result = await gateway.bulkDeleteConversations({ conversationIds: ids });
    if (!selection.live()) return null;
    const deleted = new Set(result.deletedIds);
    for (const id of deleted) {
      drafts.remove(id);
      for (const key of positions.current.keys()) {
        if (key.startsWith(id + ".")) positions.current.delete(key);
      }
      submissions.forget(id);
    }
    // A delete may finish while the user is opening another conversation.
    const visible = selection.selectedId();
    if (visible && deleted.has(visible)) select(null, true);
    if (deleted.size) {
      forget(deleted);
      cleanup.setCount(result.pendingFiles ?? null);
    }
    return result;
  }

  async function handleDelete(id: string) {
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
    await selection.run("删除对话失败", async (view) => {
      const result = await deleteIdle([id]);
      if (result?.skippedActiveIds.includes(id)) view.report("对话正在执行，请先停止运行再删除。");
    });
  }

  async function handleRename(id: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed) return false;
    return (
      (await selection.run("重命名对话失败", async (view) => {
        const updated = await gateway.updateConversation({ conversationId: id, title: trimmed });
        if (!view.current()) return false;
        setSelected((prev) => (prev && prev.id === id ? { ...prev, title: updated.title } : prev));
        reloadList();
        return true;
      })) ?? false
    );
  }

  async function handleTogglePin(id: string, pinned: boolean): Promise<void> {
    await selection.run(pinned ? "置顶对话失败" : "取消置顶失败", async (view) => {
      const updated = await gateway.updateConversation({ conversationId: id, pinned });
      if (!view.current()) return;
      setSelected((prev) =>
        prev && prev.id === id ? { ...prev, pinnedAt: updated.pinnedAt ?? null } : prev,
      );
      reloadList();
    });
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
    return (await selection.run("批量删除对话失败", () => deleteIdle(ids))) ?? null;
  }

  return {
    state,
    errorMessage: errorMessage ?? runError ?? listError,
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
    handleSuggestedStep,
    isSendRetry,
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
    retryRead: () => {
      if (!selected || listError) reloadList();
      if (selected && (errorMessage || runError)) void handleOpen(selected.id);
      else setErrorMessage(null);
    },
    changeDraft: (text: string) => {
      if (selectedId) {
        drafts.change(selectedId, text);
        increment((n) => n + 1);
      }
    },
  };
}
export type ConversationController = ReturnType<typeof useConversation>;
