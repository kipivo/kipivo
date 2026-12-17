import { useEffect, useEffectEvent, useRef, useState } from "react";
import { events } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

// Subscribe before the first read. One trailing read covers a burst of hints,
// including any that arrive while a request is in flight.
// A numeric signal reuses the parent conversation's cursor. A null key means
// the caller already has the requested page in the parent snapshot.
export function useTaskRead<T>(
  key: string | null,
  read: (signal: AbortSignal) => Promise<T>,
  signal: boolean | number = true,
) {
  const watch = signal === true;
  const notify = useRef<() => void>(undefined);
  const [result, setResult] = useState<{ key: string; value?: T; error?: string }>();
  const [retry, setRetry] = useState(0);
  const request = useEffectEvent(read);
  useEffect(() => {
    if (typeof signal === "number") notify.current?.();
  }, [signal]);
  useEffect(() => {
    if (key == null) return;
    const requestKey = key;
    const controller = new AbortController();
    let busy = false,
      dirty = false;
    let timeout: number | undefined;
    const schedule = () => {
      if (controller.signal.aborted) return;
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
      if (controller.signal.aborted) return;
      if (busy) {
        dirty = true;
        return;
      }
      busy = true;
      try {
        const value = await request(controller.signal);
        if (!controller.signal.aborted) setResult({ key: requestKey, value });
      } catch (e) {
        if (!controller.signal.aborted)
          setResult({ key: requestKey, error: formatAppError(e, "无法读取任务，请刷新后重试。") });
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
    notify.current = schedule;
    queueMicrotask(() => void load());
    return () => {
      notify.current = undefined;
      controller.abort();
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
