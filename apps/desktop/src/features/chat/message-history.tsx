import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, Pencil } from "@kipivo/ui/icons";
import { ScheduleCards } from "../schedules/schedule-cards";
import { AnswerActions } from "./answer-actions";
import { RetryModel, type Selection } from "./retry-model";
import { outputLimitLabel, RunFailure, unresolvedAttempts } from "./run-failure";
import type { ProviderView } from "../../mygo.gen";
import { AnswerText } from "./answer-text";
import { ToolTimelineView } from "./tool-timeline-view";
import { usageLabel } from "./usage";
import type { ConversationController } from "./useConversation";
import type { ConversationSnapshot, RunSummary } from "./types";

export function MessageHistory({
  botName,
  memoryReview,
  nextStepsReview,
  chat,
  selected,
  providers,
  selection,
  openModelSettings,
  openSchedules,
  openWeb,
}: {
  botName?: string;
  memoryReview?: ReactNode;
  nextStepsReview?: ReactNode;
  providers: ProviderView[];
  selection: Selection;
  openModelSettings: () => void;
  openWeb: () => void;
  openSchedules: () => void;
  chat: ConversationController;
  selected: ConversationSnapshot;
}) {
  const {
    busy,
    editing,
    setEditing,
    activeRunId,
    positions,
    handleSwitchSibling,
    handleSaveEdit,
    handleRegenerate,
    toolTimeline,
    resolvingCallId,
    handleResolveApproval,
  } = chat;
  const scroll = useRef<HTMLElement>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const [following, setFollowing] = useState(true);
  const key = selected.id + "." + (selected.activeLeafMessageId ?? "");
  useLayoutEffect(() => {
    const el = scroll.current!;
    const pos = positions.current.get(key) ?? { top: 0, follow: true };
    const restore = () => {
      if (pos.follow) el.scrollTop = el.scrollHeight;
      else {
        const anchor = Array.from(el.querySelectorAll<HTMLElement>("[data-message]")).find(
          (row) => row.dataset.message === pos.anchor,
        );
        el.scrollTop = anchor ? anchor.offsetTop - (pos.offset ?? 0) : pos.top;
      }
    };
    restore();
    const remember = () => {
      pos.top = el.scrollTop;
      pos.follow = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
      const anchor = Array.from(el.querySelectorAll<HTMLElement>("[data-message]")).find(
        (row) => row.offsetTop + row.offsetHeight > el.scrollTop,
      );
      pos.anchor = anchor?.dataset.message;
      pos.offset = (anchor?.offsetTop ?? 0) - el.scrollTop;
      positions.current.set(key, pos);
      setFollowing(pos.follow);
    };
    el.addEventListener("scroll", remember);
    const observer = new ResizeObserver(() => {
      restore();
      setFollowing(pos.follow);
    });
    observer.observe(el.firstElementChild!);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", remember);
    };
  }, [key, positions]);
  function tools(runId: string) {
    return (
      <ToolTimelineView
        key={runId}
        items={toolTimeline.filter((item) => item.runId === runId)}
        activeRunId={activeRunId}
        resolvingCallId={resolvingCallId}
        onResolveApproval={handleResolveApproval}
        openConversation={(id) => void chat.handleOpen(id)}
        openWeb={openWeb}
      />
    );
  }
  const attempts = new Map<string, RunSummary[]>();
  for (const run of selected.unattachedTerminalRuns ?? []) {
    const group = attempts.get(run.inputMessageId);
    if (group) group.push(run);
    else attempts.set(run.inputMessageId, [run]);
  }
  return (
    <div className="relative min-h-0 flex-1">
      {retry && (
        <RetryModel
          providers={providers}
          selection={selection}
          close={() => setRetry(null)}
          confirm={(value) => {
            setRetry(null);
            void handleRegenerate(retry, value);
          }}
        />
      )}
      <section
        aria-label="消息历史"
        ref={scroll}
        className="relative h-full overflow-y-auto overscroll-contain px-4 [overflow-anchor:none]"
      >
        <div className="mx-auto max-w-3xl space-y-4 py-6">
          {!selected.selectedPath.length && !activeRunId && (
            <p className="py-12 text-center text-sm text-secondary">
              在下方输入消息，开始这段对话。
            </p>
          )}
          {/* WebKit paints selection across block margins. Keep the space between messages in a flex gap. */}
          <ul className="flex flex-col gap-6">
            {selected.selectedPath.map((msg, index) => {
              const origin =
                msg.delegatedFrom ?? (index === 0 ? selected.delegatedFrom : undefined);
              const rawText = msg.parts
                .filter((part) => part.kind === "text")
                .map((part) => part.content)
                .join("");
              const body = msg.localEdit ?? rawText;
              const isUser = msg.role === "user";
              const copyLabel = isUser ? "复制消息" : "复制";
              const sibling = selected.siblings.find((s) => s.messageId === msg.id);
              const isEditingThis = editing?.messageId === msg.id;
              const failedRuns = attempts.get(msg.id) ?? [];
              const unresolved = unresolvedAttempts(failedRuns, selected.selectedPath[index + 1]);
              const failed =
                selected.activeRun?.inputMessageId === msg.id ? undefined : unresolved.at(-1);

              const rid = msg.producingRunId;
              const limit = rid ? selected.outputLimits?.[rid] : undefined;
              const directReply =
                rid &&
                toolTimeline.some(
                  (item) =>
                    item.runId === rid &&
                    (item.toolName === "delegate_bot_direct" ||
                      item.toolName === "delegate_bot_session"),
                );
              const sources = rid
                ? toolTimeline
                    .filter((item) => item.runId === rid)
                    .flatMap((item) => item.sources ?? [])
                : [];
              return (
                <li
                  key={msg.id}
                  data-message={msg.id}
                  className={
                    isUser
                      ? "ml-auto flex w-fit max-w-[85%] flex-col rounded-2xl bg-hover px-4 py-2.5"
                      : "min-w-0"
                  }
                >
                  {rid && tools(rid)}
                  <div
                    className={`flex items-center justify-between gap-2 text-[11px] text-secondary ${isUser ? "select-none" : ""}`}
                  >
                    <div className="flex items-center gap-2">
                      <span>
                        {isUser
                          ? origin
                            ? "委派任务"
                            : "我"
                          : directReply
                            ? "协作回复"
                            : (botName ?? "Kipivo")}
                      </span>
                      {origin && (
                        <button
                          type="button"
                          disabled={busy}
                          className="text-xs text-accent"
                          onClick={() => void chat.handleOpen(origin)}
                        >
                          ← 返回委派对话
                        </button>
                      )}
                      {msg.completionState === "interrupted" && (
                        <span>生成中断，已保留部分内容</span>
                      )}
                      {msg.completionState === "failed" && (
                        <span>
                          {limit !== undefined ? outputLimitLabel(limit) : "生成失败"}
                          ，已保留部分内容
                        </span>
                      )}
                      {msg.completionState === "cancelled" && <span>已停止</span>}
                      {msg.localEdit ? (
                        <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-ink">
                          本地已编辑
                        </span>
                      ) : null}
                    </div>
                    {sibling && sibling.siblingIds.length > 1 ? (
                      <div className="inline-flex items-center gap-1" aria-label="版本切换">
                        <button
                          type="button"
                          disabled={busy || sibling.index <= 0}
                          aria-label="上一版本"
                          onClick={() =>
                            void handleSwitchSibling(sibling.siblingIds[sibling.index - 1]!)
                          }
                          className="rounded px-1 hover:bg-surface hover:text-ink disabled:opacity-40"
                        >
                          ‹
                        </button>
                        <span>
                          {sibling.index + 1}/{sibling.siblingIds.length}
                        </span>
                        <button
                          type="button"
                          disabled={busy || sibling.index >= sibling.siblingIds.length - 1}
                          aria-label="下一版本"
                          onClick={() =>
                            void handleSwitchSibling(sibling.siblingIds[sibling.index + 1]!)
                          }
                          className="rounded px-1 hover:bg-surface hover:text-ink disabled:opacity-40"
                        >
                          ›
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {isEditingThis ? (
                    <div className="mt-2 space-y-6">
                      <textarea
                        rows={2}
                        value={editing.text}
                        onChange={(event) =>
                          setEditing((prev) =>
                            prev ? { ...prev, text: event.target.value } : null,
                          )
                        }
                        aria-label={editing.mode === "answer" ? "本地编辑回答" : "编辑问题并重发"}
                        className="w-full resize-none rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                      />
                      <div className="flex justify-end gap-2 text-[11px]">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setEditing(null)}
                          className="rounded-md border border-line px-2 py-0.5 text-secondary hover:text-ink"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busy || editing.text.trim().length === 0}
                          onClick={() => void handleSaveEdit()}
                          className="rounded-md bg-ink px-2 py-0.5 font-medium text-canvas disabled:opacity-50"
                        >
                          {editing.mode === "answer" ? "保存" : "发送分支"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {msg.role === "assistant" ? (
                        <AnswerText text={body} />
                      ) : (
                        <p className="mt-1 text-sm leading-6 whitespace-pre-wrap wrap-anywhere">
                          {body}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1 self-end text-xs text-secondary [&_button]:rounded-lg [&_button]:p-1.5 [&_button]:select-none [&_button:hover]:bg-hover [&_button:disabled]:opacity-40">
                        <button
                          type="button"
                          title={copyLabel}
                          aria-label={copyLabel}
                          onClick={() => void chat.handleCopy(msg.id, body)}
                        >
                          {chat.copiedId === msg.id ? <Check size={15} /> : <Copy size={15} />}
                        </button>
                        {msg.role === "assistant" ? (
                          <AnswerActions
                            chat={chat}
                            msg={msg}
                            body={body}
                            retry={() => setRetry(msg.id)}
                            sources={sources}
                            usage={rid ? usageLabel(selected.toolEvents ?? [], rid) : ""}
                          />
                        ) : (
                          <button
                            type="button"
                            title="编辑重发"
                            aria-label="编辑重发"
                            disabled={busy || !!activeRunId}
                            onClick={() =>
                              setEditing({ messageId: msg.id, mode: "question", text: rawText })
                            }
                          >
                            <Pencil size={15} />
                          </button>
                        )}
                      </div>
                    </>
                  )}

                  {!isUser && index === selected.selectedPath.length - 1 && memoryReview}
                  {!isUser && index === selected.selectedPath.length - 1 && nextStepsReview}
                  {failedRuns.map((run) => tools(run.id))}
                  {failed && (
                    <RunFailure
                      run={failed}
                      count={unresolved.length}
                      limit={selected.outputLimits?.[failed.id]}
                      usage={usageLabel(selected.toolEvents ?? [], failed.id)}
                      busy={busy || !!activeRunId}
                      retry={() => setRetry(msg.id)}
                      openSettings={
                        failed.providerId === selection.providerId &&
                        failed.modelId === selection.modelId
                          ? openModelSettings
                          : undefined
                      }
                    />
                  )}
                </li>
              );
            })}
          </ul>

          {activeRunId && !selected.selectedPath.some((m) => m.producingRunId === activeRunId) && (
            <div>
              {tools(activeRunId)}
              <output className="mt-3 text-xs text-secondary">等待回复…</output>
            </div>
          )}
          <ScheduleCards
            key={selected.id}
            conversation={selected.id}
            manage={openSchedules}
            openWeb={openWeb}
          />
        </div>
      </section>
      {!following && (
        <button
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border border-line bg-surface px-3 py-1 text-xs shadow"
          onClick={() => {
            const el = scroll.current!;
            el.scrollTop = el.scrollHeight;
          }}
        >
          跳至最新 ↓
        </button>
      )}
    </div>
  );
}
