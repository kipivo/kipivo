import { useState } from "react";
import { cn, uiButton } from "@kipivo/ui";
import { CalendarClock, ChevronDown } from "@kipivo/ui/icons";
import {
  Automations,
  Schedules,
  type ConversationSchedules,
  type ScheduleSummary,
} from "../../mygo.gen";
import { scheduleError } from "./bridge";
import { instantLabel, target } from "./schedule";
import { ScheduleResult } from "./schedule-result";
import { useScheduleRead } from "./useScheduleRead";

export function ScheduleCards({
  conversation,
  manage,
  openWeb,
}: {
  conversation: string;
  openWeb: () => void;
  manage: () => void;
}) {
  const [data, setData] = useState<ConversationSchedules>();
  const [expanded, expand] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  useScheduleRead(
    JSON.stringify([conversation, revision]),
    async () => (await Schedules.query({ conversation })).conversation,
    (value) => {
      setData(value);
      setError("");
    },
    () => setError("暂时无法读取这条对话的定时任务。"),
  );
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      refresh((n) => n + 1);
    } catch (cause) {
      setError(scheduleError(cause));
    } finally {
      setBusy(false);
    }
  }
  function cancel(item: ScheduleSummary) {
    if (window.confirm("取消这个定时任务的后续执行？已生成的记录会保留。"))
      void change(() => Schedules.invoke({ cancel: target(item) }));
  }
  if (!data?.total && !error) return null;
  const upcoming = data?.upcoming ?? [];
  const results = data?.results ?? [];
  const extra = Math.max(upcoming.length - 1, 0) + Math.max(results.length - 1, 0);
  return (
    <section
      aria-label="对话定时任务"
      className="space-y-2 border-t border-line pt-3 text-xs text-secondary"
    >
      <div className="flex flex-wrap items-center gap-2">
        <CalendarClock size={15} />
        <h3 className="font-medium text-ink">定时任务</h3>
        <span>所有分支可见</span>
        <button type="button" className="ms-auto py-1 font-medium hover:text-ink" onClick={manage}>
          管理定时任务
        </button>
      </div>
      {error && (
        <p role="alert" className="text-accent">
          {error}
        </p>
      )}
      <ul className="divide-y divide-line">
        {upcoming.slice(0, expanded ? upcoming.length : 1).map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2 py-1.5">
            <span className="truncate font-medium text-ink">{s.name}</span>
            <span className="tabular-nums">下次执行 · {instantLabel(s.nextRunAt, s.timezone)}</span>
            <button
              type="button"
              className={cn(uiButton.secondary, "ms-auto")}
              disabled={busy}
              onClick={() => cancel(s)}
            >
              取消任务
            </button>
          </li>
        ))}
        {results.slice(0, expanded ? results.length : 1).map((item) => (
          <li key={item.id} className="py-2">
            <ScheduleResult
              openWeb={openWeb}
              item={item}
              read={() => void change(() => Automations.markRead(item.id))}
            />
          </li>
        ))}
      </ul>
      {!!extra && (
        <button
          type="button"
          className="flex items-center gap-1 py-1 hover:text-ink"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ChevronDown size={13} className={expanded ? "rotate-180" : ""} />
          {expanded ? "收起" : "另外 " + extra + " 条记录"}
        </button>
      )}
    </section>
  );
}
