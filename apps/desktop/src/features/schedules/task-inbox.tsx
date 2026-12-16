import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { Automations, events, type TaskResult } from "../../mygo.gen";

const smallButton =
  "shrink-0 rounded-lg border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50";

export function TaskInbox({
  focus,
  labels,
  refreshKey,
  openResult,
}: {
  focus: string;
  labels: Record<TaskResult["status"], string>;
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

  const openNotification = useEffectEvent((item: TaskResult) => read(item, true));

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
        const [items, count] = await Promise.all([
          Automations.inbox(focus, filter, offset),
          Automations.unread(),
        ]);
        if (!live) return;
        setRows(items ?? []);
        setUnread(count);
        setError("");
        const result = items?.find((i) => i.id === focus);
        if (result?.conversationId && opened.current !== focus) {
          opened.current = focus;
          await openNotification(result);
        }
      } catch {
        if (live) setError("无法读取任务中心。");
      } finally {
        inFlight = false;
        if (live && queued) {
          queued = false;
          void refresh();
        }
      }
    }
    void refresh();
    const offSchedule = isMyGo() ? events.scheduleChanged.on(() => void refresh()) : undefined;
    const offRun = isMyGo()
      ? events.chatRunEvent.on((ev) => {
          if (
            ev.kind === "run.completed" ||
            ev.kind === "run.failed" ||
            ev.kind === "run.cancelled"
          ) {
            void refresh();
          }
        })
      : undefined;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      offSchedule?.();
      offRun?.();
      window.removeEventListener("focus", onFocus);
    };
  }, [focus, filter, offset, refreshKey, revision]);

  return (
    <section className="mb-5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium text-secondary">任务中心 · {unread} 未读</h3>
        <select
          className="rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs text-ink outline-none focus:border-ink/40"
          aria-label="筛选执行记录"
          value={filter}
          onChange={(e) => {
            setOffset(0);
            setFilter(e.target.value);
          }}
        >
          <option value="">全部记录</option>
          <option value="unread">未读</option>
          {Object.entries(labels).map(([k, v]) => (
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
              <li key={item.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {item.unread && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-brand"
                      />
                    )}
                    <p className="truncate font-medium text-ink">{item.name}</p>
                    <span className="shrink-0 rounded-full border border-line bg-canvas px-2 py-0.5 text-[10px] text-secondary">
                      {labels[item.status]}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-secondary">
                    {new Date(item.time).toLocaleString()}
                    {item.reason ? ` · ${item.reason}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {item.conversationId && (
                    <button
                      type="button"
                      className={smallButton}
                      onClick={() => void read(item, true)}
                    >
                      打开对话
                    </button>
                  )}
                  {item.unread && (
                    <button
                      type="button"
                      className={smallButton}
                      onClick={() => void read(item, false)}
                    >
                      标为已读
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-4 text-center text-secondary">暂无匹配的执行记录</p>
        )}
      </div>

      {(offset > 0 || rows.length === 25) && (
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={smallButton}
            disabled={!offset}
            onClick={() => setOffset((n) => n - 25)}
          >
            上一页
          </button>
          <button
            type="button"
            className={smallButton}
            disabled={rows.length < 25}
            onClick={() => setOffset((n) => n + 25)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
