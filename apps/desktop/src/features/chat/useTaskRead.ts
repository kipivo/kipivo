import { useEffect, useEffectEvent, useState } from "react";
import { events } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

// Subscribe before the first read. One trailing read covers a burst of hints,
// including any that arrive while a request is in flight.
export function useTaskRead<T>(key: string, read: () => Promise<T>, watch = true) {
  const [result, setResult] = useState<{ key: string; value?: T; error?: string }>();
  const [retry, setRetry] = useState(0);
  const request = useEffectEvent(read);
  useEffect(() => {
    let live = true,
      busy = false,
      dirty = false;
    let timeout: number | undefined;
    const schedule = () => {
      if (!live) return;
      if (busy) {
        dirty = true;
        return;
      }
      if (timeout === undefined)
        timeout = window.setTimeout(() => {
          timeout = undefined;
          void load();
        }, 200);
    };
    async function load() {
      if (!live) return;
      if (busy) {
        dirty = true;
        return;
      }
      busy = true;
      try {
        const value = await request();
        if (live) setResult({ key, value });
      } catch (e) {
        if (live) setResult({ key, error: formatAppError(e, "无法读取任务，请刷新后重试。") });
      } finally {
        busy = false;
        if (dirty) {
          dirty = false;
          schedule();
        }
      }
    }
    const off = watch ? events.chatRunEvent.on(schedule) : undefined;
    const timer = watch ? window.setInterval(schedule, 5000) : undefined;
    if (watch) {
      window.addEventListener("focus", schedule);
      window.addEventListener("online", schedule);
    }
    void load();
    return () => {
      live = false;
      off?.();
      window.clearTimeout(timeout);
      window.clearInterval(timer);
      window.removeEventListener("focus", schedule);
      window.removeEventListener("online", schedule);
    };
  }, [key, watch, retry]);
  return {
    value: result?.key === key ? result.value : undefined,
    error: result?.key === key ? result.error : undefined,
    refresh: () => setRetry((x) => x + 1),
  };
}
