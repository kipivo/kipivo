import { useEffect, useEffectEvent } from "react";
import type { ConversationClient } from "./bridge";
import type { ConversationSnapshot, RunEvent } from "./types";

export function contiguousCursor(after: number, events: RunEvent[], id: string) {
  let cursor = after;
  for (const ev of events) {
    if (ev.runId !== id || ev.seq <= cursor) continue;
    if (ev.seq !== cursor + 1) return null;
    cursor = ev.seq;
  }
  return cursor;
}

// Notifications wake a serialized store read. A late response never owns a new selection.
export function useRunSubscription(
  gateway: ConversationClient,
  snapshot: ConversationSnapshot | null,
  setSnapshot: (value: ConversationSnapshot) => void,
  report: (text: string) => void,
) {
  const thread = snapshot?.id,
    run = snapshot?.activeRun?.id;
  const readCursor = useEffectEvent(() => snapshot?.cursorSeq ?? 0);
  const accept = useEffectEvent((value: ConversationSnapshot) => {
    if (
      value.id === thread &&
      value.selectionRevision >= (snapshot?.selectionRevision ?? 0) &&
      (!value.activeRun || value.activeRun.id !== run || value.cursorSeq >= readCursor())
    )
      setSnapshot(value);
  });
  const error = useEffectEvent(report);
  useEffect(() => {
    if (!thread || !run) return;
    let alive = true,
      busy = false,
      again = false,
      cursor = readCursor(),
      wakeSeq = cursor;
    async function drain() {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          const events = await gateway.listRunEvents(run!, cursor);
          if (!alive) return;
          const next = contiguousCursor(cursor, events, run!);
          if (next === cursor && wakeSeq <= cursor) continue;
          const latest = await gateway.getConversation(thread!);
          if (!alive) return;
          if (latest.activeRun?.id === run && latest.cursorSeq < (next ?? wakeSeq))
            throw Error("gap");
          cursor = latest.cursorSeq;
          accept(latest);
          if (latest.activeRun?.id !== run) break;
        } while (again && alive);
      } catch {
        if (alive) error("消息暂时未能同步，正在重新连接。");
      } finally {
        busy = false;
      }
    }
    const stop = gateway.subscribeRunEvents(run, (event) => {
      if (!alive || event.runId !== run || event.seq <= cursor) return;
      wakeSeq = Math.max(wakeSeq, event.seq);
      void drain();
    });
    void drain();
    const timer = window.setInterval(() => void drain(), 3000);
    return () => {
      alive = false;
      stop();
      window.clearInterval(timer);
    };
  }, [gateway, thread, run]);
}
