import { useEffectEvent, useEffect, useRef, useState } from "react";
import { Automations, type TaskResult } from "../../mygo.gen";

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
        setRevision((n) => n + 1);
      } catch {
        setError("无法更新未读状态。");
      }
    }
  }
  const openNotification = useEffectEvent((item: TaskResult) => read(item, true));
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function poll() {
      try {
        const [items, count] = await Promise.all([
          Automations.inbox(focus, filter, offset),
          Automations.unread(),
        ]);
        if (!live) return;
        setRows(items ?? []);
        setUnread(count);
        const result = items?.find((i) => i.id === focus);
        if (result?.conversationId && opened.current !== focus) {
          opened.current = focus;
          await openNotification(result);
        }
      } catch {
        if (live) setError("无法读取任务中心。");
      } finally {
        if (live) timer = window.setTimeout(poll, 3000);
      }
    }
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [focus, filter, offset, refreshKey, revision]);
  return (
    <section className="mb-4 space-y-2 border-b border-line pb-4 text-xs">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">任务中心 · {unread} 未读</h3>
        <select
          className="rounded-lg border border-line bg-canvas px-2 py-1"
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
      {error && <p role="alert">{error}</p>}
      <ul className="max-h-48 divide-y divide-line overflow-y-auto">
        {rows.map((item) => (
          <li key={item.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate">
                {item.unread && <span className="mr-1 text-accent">●</span>}
                {item.name}
              </p>
              <p className="text-secondary">
                {new Date(item.time).toLocaleString()} · {labels[item.status]} {item.reason}
              </p>
            </div>
            {item.conversationId && <button onClick={() => void read(item, true)}>打开对话</button>}
            {item.unread && <button onClick={() => void read(item, false)}>标为已读</button>}
          </li>
        ))}
      </ul>
      {!rows.length && <p className="text-secondary">暂无匹配的执行记录</p>}
      {(offset > 0 || rows.length === 25) && (
        <div className="flex justify-end gap-3">
          <button disabled={!offset} onClick={() => setOffset((n) => n - 25)}>
            上一页
          </button>
          <button disabled={rows.length < 25} onClick={() => setOffset((n) => n + 25)}>
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
