import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { events } from "../../mygo.gen";

// Serialize refreshes for each query. A burst during a read needs one trailing
// read, and changing the filter or visible history invalidates the old result.
export function useScheduleRead<T>(
  key: string,
  read: () => Promise<T>,
  accept: (value: T) => void,
  failed: () => void,
) {
  const request = useEffectEvent(read);
  const apply = useEffectEvent(accept);
  const report = useEffectEvent(failed);
  const [loading, setLoading] = useState(true);
  const revision = useRef(0);
  useEffect(() => {
    let live = true;
    let busy = false;
    let queued = false;
    async function refresh() {
      if (!live) return;
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      const started = revision.current;
      setLoading(true);
      try {
        const value = await request();
        if (live && started === revision.current) apply(value);
      } catch {
        if (live && started === revision.current) report();
      } finally {
        busy = false;
        if (live && (queued || started !== revision.current)) {
          queued = false;
          void refresh();
        } else if (live) setLoading(false);
      }
    }
    const wake = () => void refresh();
    const offSchedule = isMyGo() ? events.scheduleChanged.on(wake) : undefined;
    const offRun = isMyGo()
      ? events.chatRunEvent.on(({ kind }) => {
          if (
            kind === "run.completed" ||
            kind === "run.failed" ||
            kind === "run.cancelled" ||
            kind === "run.interrupted"
          )
            wake();
        })
      : undefined;
    window.addEventListener("focus", wake);
    // A discarded mount must not send a native request during Strict Mode replay.
    queueMicrotask(wake);
    return () => {
      live = false;
      offSchedule?.();
      offRun?.();
      window.removeEventListener("focus", wake);
    };
  }, [key]);
  // A successful local edit only needs a follow-up read if it raced a query.
  function invalidatePending() {
    revision.current++;
  }
  return { loading, invalidatePending };
}
