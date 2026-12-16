import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { CancelBranch } from "../chat/cancel-branch";
import { Users } from "@kipivo/ui/icons";
import { Bots, events, type DelegationView } from "../../mygo.gen";
import type { ToolTimelineItem } from "../chat/tool-timeline";

const DELEGATION_REFRESH_KINDS = new Set([
  "tool.requested",
  "tool.finished",
  "run.queued",
  "run.started",
  "run.waiting_approval",
  "run.completed",
  "run.failed",
  "run.cancelled",
]);

export function DelegationCard({
  item,
  active,
  busy,
  open,
  resolve,
}: {
  item: ToolTimelineItem;
  active: boolean;
  busy: boolean;
  open: (id: string) => void;
  resolve: (choice: "allow_once" | "deny") => void;
}) {
  const { runId, callId, status } = item;
  const [view, setView] = useState<DelegationView>();
  const [error, setError] = useState(false);
  const pending = active && (status === "requested" || status === "waiting_approval");
  useEffect(() => {
    let live = true;
    let inFlight = false;
    let queued = false;
    async function refresh() {
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      try {
        const result = await Bots.getDelegation(runId, callId);
        if (!live) return;
        setView(result);
        setError(false);
      } catch {
        if (live) setError(true);
      } finally {
        inFlight = false;
        if (live && queued) {
          queued = false;
          void refresh();
        }
      }
    }
    void refresh();
    const off =
      pending && isMyGo()
        ? events.chatRunEvent.on((ev) => {
            if (ev.runId === runId || DELEGATION_REFRESH_KINDS.has(ev.kind)) {
              void refresh();
            }
          })
        : undefined;
    return () => {
      live = false;
      off?.();
    };
  }, [pending, runId, callId, status, busy]);
  const task =
    pending && status === "waiting_approval" && view?.status === "pending" && !error
      ? view.task
      : "";
  const reference = item.toolName === "delegate_bot_reference";
  const session = item.toolName === "delegate_bot_session";
  const direct = session || item.toolName === "delegate_bot_direct";
  const caption =
    status === "completed"
      ? reference
        ? "已引用"
        : "已返回结果"
      : status === "expired"
        ? "审批已过期"
        : status === "denied"
          ? "已拒绝"
          : status === "failed" || status === "blocked"
            ? "操作未完成"
            : !active
              ? "已结束"
              : view?.status === "waiting_approval"
                ? "子任务等待审批"
                : task
                  ? "等待确认"
                  : "处理中";
  const badgeClass =
    status === "completed"
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      : status === "failed" || status === "blocked" || status === "denied" || status === "expired"
        ? "border-accent/30 bg-accent/10 text-accent"
        : task || view?.status === "waiting_approval"
          ? "border-brand/30 bg-brand/10 text-brand"
          : "border-line bg-canvas text-secondary";
  const showFooter =
    (pending &&
      view?.conversationId &&
      ["queued", "running", "waiting_approval"].includes(view.status)) ||
    !!view?.conversationId;
  return (
    <li className="space-y-2.5 rounded-xl border border-line bg-surface px-3.5 py-3 text-xs">
      <div className="flex items-center gap-2">
        <Users size={15} className="shrink-0 text-brand" />
        <strong className="min-w-0 flex-1 font-medium wrap-anywhere text-ink">
          {reference
            ? "只读引用 · "
            : session
              ? "发送至会话 · "
              : direct
                ? "发给 Bot · "
                : "委派给 "}
          {item.displaySummary || "协作伙伴"}
        </strong>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${badgeClass}`}
        >
          {caption}
        </span>
      </div>
      {item.destination && (
        <p className="break-all text-[11px] text-secondary">接收模型 · {item.destination}</p>
      )}
      {task && (
        <>
          {item.expiresAt && (
            <p className="text-secondary">
              请在 {new Date(item.expiresAt).toLocaleTimeString()} 前确认
            </p>
          )}
          <p className="max-h-48 overflow-auto rounded-lg bg-hover p-2.5 whitespace-pre-wrap wrap-anywhere text-ink">
            {task}
          </p>
          <p className="leading-relaxed text-secondary">
            {reference
              ? "上方摘录会随本次任务发给当前模型。只引用所选分支最近 12 条已完成的消息，最多 12 KiB，不修改来源。"
              : session
                ? "将追加到目标会话，使用该会话的历史、附件和 Bot 权限。本对话的附件不会转发。回复将保存在两边。"
                : direct
                  ? "仅向该 Bot 发送上方内容。它会在独立会话中使用自己的记忆和权限，回复也会出现在本对话中。"
                  : "仅发送上方任务说明。对方在独立对话中使用自己的记忆和权限，最终回复会返回当前模型。"}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-lg bg-ink px-3 py-1.5 text-canvas disabled:opacity-50"
              disabled={busy}
              onClick={() => resolve("allow_once")}
            >
              {reference ? "确认引用" : direct ? "确认发送" : "确认委派"}
            </button>
            <button
              type="button"
              className="rounded-lg border border-line px-3 py-1.5 text-secondary disabled:opacity-50"
              disabled={busy}
              onClick={() => resolve("deny")}
            >
              拒绝
            </button>
          </div>
        </>
      )}
      {status === "failed" && (
        <p className="text-secondary">
          {item.errorCode === "TOOL_DENIED"
            ? "接收方或会话已变化，请检查后重新发送。"
            : "执行失败，请检查接收模型或打开会话查看详情。"}
        </p>
      )}
      {error && (
        <p role="alert" className="text-secondary">
          暂时无法读取委派详情。
        </p>
      )}
      {showFooter && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
          <div>
            {pending &&
              view?.conversationId &&
              ["queued", "running", "waiting_approval"].includes(view.status) && (
                <CancelBranch item={item} />
              )}
          </div>
          {view?.conversationId && (
            <button
              type="button"
              className="font-medium text-accent transition-opacity hover:opacity-80"
              onClick={() => open(view.conversationId)}
            >
              {view.status === "waiting_approval"
                ? "前往子任务审批"
                : session
                  ? "查看接收会话"
                  : "查看子任务"}{" "}
              →
            </button>
          )}
        </div>
      )}
    </li>
  );
}
