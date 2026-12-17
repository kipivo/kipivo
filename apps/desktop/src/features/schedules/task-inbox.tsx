import { useRef, useState } from "react";
import { useScheduleRead } from "./useScheduleRead";
import { Automations, type TaskResult } from "../../mygo.gen";

import { uiButton, uiField } from "@kipivo/ui";
import { occurrenceLabels } from "./schedule";
import { ScheduleResult } from "./schedule-result";

export function TaskInbox({
  focus,
  refreshKey,
  openResult,
  openWeb,
}: {
  openWeb: (botId: string) => void;
  focus: string;
  refreshKey: number;
  openResult: (id: string, message: string) => Promise<boolean>;
}) {
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<TaskResult[]>([]);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const opened = useRef("");

  async function read(item: TaskResult, open: boolean) {
    if (open && !(await openResult(item.conversationId, item.messageId))) {
      setError("无法打开任务对话，可能已被删除。");
      return;
    }
    if (item.unread) {
      try {
        await Automations.markRead(item.id);
        setError("");
        setRevision((n) => n + 1);
      } catch {
        setError("无法更新未读状态。");
      }
    }
  }

  const [hasMore, setHasMore] = useState(false);
  const { loading } = useScheduleRead(
    JSON.stringify([focus, filter, offset, refreshKey, revision]),
    () => Automations.inboxPage(focus, filter, offset),
    ({ items, unread, hasMore }) => {
      setRows(items ?? []);
      setUnread(unread);
      setHasMore(hasMore);
      setError("");
      const result = items?.find((i) => i.id === focus);
      if (result?.conversationId && opened.current !== focus) {
        opened.current = focus;
        void read(result, true);
      }
    },
    () => setError("无法读取任务中心。"),
  );

  return (
    <section className="mb-5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium text-secondary">任务中心 · {unread} 未读</h3>
        <select
          className={uiField}
          aria-label="筛选执行记录"
          value={filter}
          onChange={(e) => {
            setOffset(0);
            setFilter(e.target.value);
          }}
        >
          <option value="">全部记录</option>
          <option value="unread">未读</option>
          {Object.entries(occurrenceLabels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p role="alert" className="rounded-xl bg-hover px-3 py-2 text-xs text-accent">
          {error}
        </p>
      )}

      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        {rows.length > 0 ? (
          <ul className="max-h-56 divide-y divide-line overflow-y-auto">
            {rows.map((item) => (
              <li key={item.id} className="px-4 py-2.5">
                <ScheduleResult
                  openWeb={openWeb}
                  item={item}
                  read={() => void read(item, false)}
                  open={() => void read(item, true)}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-4 text-center text-secondary">
            {loading ? "正在读取执行记录…" : "暂无匹配的执行记录"}
          </p>
        )}
      </div>

      {(offset > 0 || hasMore) && (
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={uiButton.secondary}
            disabled={loading || !offset}
            onClick={() => setOffset((n) => n - 25)}
          >
            上一页
          </button>
          <button
            type="button"
            className={uiButton.secondary}
            disabled={loading || !hasMore}
            onClick={() => setOffset((n) => n + 25)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
