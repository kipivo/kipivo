import { Badge, uiButton } from "@kipivo/ui";
import type { TaskResult } from "../../mygo.gen";
import { instantLabel, occurrenceLabels, occurrenceNote, usage } from "./schedule";

// Both surfaces use the occurrence ID as their only read marker. Even a
// reminder containing Markdown or commands is displayed as literal text.
export function ScheduleResult({
  item,
  read,
  open,
  openWeb,
}: {
  item: TaskResult;
  read: () => void;
  open?: () => void;
  openWeb: (botId: string) => void;
}) {
  const note = occurrenceNote(item);
  const tokens = usage(item);
  return (
    <div className="min-w-0 space-y-1 text-xs text-secondary">
      <div className="flex flex-wrap items-center gap-2">
        {item.unread && (
          <span className="size-1.5 shrink-0 rounded-full bg-brand">
            <span className="sr-only">未读</span>
          </span>
        )}
        <span className="min-w-0 truncate font-medium text-ink">{item.name}</span>
        <Badge
          tone={
            item.status === "completed"
              ? "success"
              : item.status === "failed" || item.status === "blocked"
                ? "danger"
                : "neutral"
          }
        >
          {occurrenceLabels[item.status]}
        </Badge>
        <div className="ms-auto flex gap-1.5">
          {open && item.conversationId && (
            <button type="button" className={uiButton.secondary} onClick={open}>
              打开对话
            </button>
          )}
          {item.unread && (
            <button type="button" className={uiButton.secondary} onClick={read}>
              标为已读
            </button>
          )}
        </div>
      </div>
      {item.result && (
        <p className="max-h-52 overflow-y-auto text-sm leading-6 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
          {item.result}
        </p>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums">
        {!!item.dueMs && <span>计划于 {instantLabel(item.dueMs, item.timezone)}</span>}
        {item.startedAt && item.startedAt !== item.finishedAt && (
          <span>开始于 {instantLabel(item.startedAt, item.timezone)}</span>
        )}
        <span>
          {item.finishedAt ? "结束于 " : "更新于 "}
          {instantLabel(item.finishedAt || item.time, item.timezone)}
        </span>
        {note && <span>{note}</span>}
        {[
          "missing_evidence",
          "search_blocked",
          "search_unavailable",
          "tools_required",
          "missing_scheduled_grant",
          "scheduled_access_changed",
        ].includes(item.reason) && (
          <button
            type="button"
            className="font-medium text-accent hover:underline"
            onClick={() => openWeb(item.botId)}
          >
            检查联网设置
          </button>
        )}
        {tokens && <span>{tokens}</span>}
        {!!item.tokenLimit && <span>本次预算 {item.tokenLimit} Token</span>}
      </div>
    </div>
  );
}
