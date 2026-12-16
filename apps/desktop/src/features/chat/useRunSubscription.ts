import { useEffect, useEffectEvent } from "react";
import { parsePayload } from "./tool-timeline";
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

// The first chunk creates the answer and changes selection. Use a snapshot for
// that change, for non-text events and for any missing or incompatible data.
export function appendRunText(
  base: ConversationSnapshot,
  events: RunEvent[],
): ConversationSnapshot | null {
  const run = base.activeRun;
  const leaf = base.selectedPath.at(-1);
  if (
    !run ||
    !leaf ||
    leaf.role !== "assistant" ||
    leaf.producingRunId !== run.id ||
    leaf.completionState !== "pending" ||
    leaf.id !== base.activeLeafMessageId
  )
    return null;
  let cursor = base.cursorSeq;
  const parts = leaf.parts.slice();
  for (const ev of events) {
    if (ev.runId !== run.id || ev.seq <= cursor) continue;
    if (ev.seq !== cursor + 1 || ev.kind !== "message.appended") return null;
    const payload = parsePayload(ev.payload);
    if (payload?.messageId !== leaf.id || typeof payload.delta !== "string") return null;
    parts.push({ messageId: leaf.id, ordinal: parts.length, kind: "text", content: payload.delta });
    cursor = ev.seq;
  }
  if (cursor === base.cursorSeq) return base;
  return {
    ...base,
    cursorSeq: cursor,
    activeRun: { ...run, lastSeq: cursor },
    selectedPath: [...base.selectedPath.slice(0, -1), { ...leaf, parts }],
  };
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
  const current = useEffectEvent(() => snapshot);
  const accept = useEffectEvent((value: ConversationSnapshot) => {
    if (
      !snapshot ||
      value.id !== thread ||
      snapshot?.activeRun?.id !== run ||
      value.selectionRevision < snapshot.selectionRevision ||
      (value.activeRun?.id === run && value.cursorSeq < snapshot.cursorSeq)
    )
      return;
    setSnapshot(value);
  });
  const error = useEffectEvent(report);
  useEffect(() => {
    if (!thread || !run) return;
    const id = run,
      conversation = thread;
    let alive = true,
      busy = false,
      again = false;
    let base = current()!;
    let wakeSeq = base.cursorSeq;
    async function drain() {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          const visible = current();
          if (visible?.activeRun?.id !== id) return;
          if (
            visible.cursorSeq >= base.cursorSeq ||
            visible.selectionRevision > base.selectionRevision
          )
            base = visible;
          const cursor = base.cursorSeq;
          const page = await gateway.readRunPage?.(id, cursor);
          const events = page?.events ?? (await gateway.listRunEvents(id, cursor));
          if (!alive) return;
          const next = contiguousCursor(cursor, events, id);
          const changed =
            page &&
            (page.reset ||
              page.selectionRevision !== base.selectionRevision ||
              page.status !== base.activeRun?.status);
          if (
            !changed &&
            next === cursor &&
            wakeSeq <= cursor &&
            (!page || page.lastSeq === cursor)
          )
            continue;
          const updated =
            page && !changed && next !== null && next > cursor ? appendRunText(base, events) : null;
          if (updated) {
            base = updated;
            accept(updated);
            if (page && next !== null && next < page.lastSeq) again = true;
            continue;
          }
          const latest = await gateway.getConversation(conversation);
          if (!alive) return;
          if (latest.activeRun?.id === id && latest.cursorSeq < (next ?? cursor) && !page?.reset)
            throw Error("gap");
          base = latest;
          accept(latest);
          if (latest.activeRun?.id !== id) break;
        } while (again && alive);
      } catch {
        if (alive) error("消息暂时未能同步，正在重新连接。");
      } finally {
        busy = false;
      }
    }
    const refresh = () => void drain();
    const stop = gateway.subscribeRunEvents(id, (event) => {
      if (!alive || (event.runId && (event.runId !== id || event.seq <= base.cursorSeq))) return;
      wakeSeq = Math.max(wakeSeq, event.seq);
      refresh();
    });
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => {
      alive = false;
      stop();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.clearInterval(timer);
    };
  }, [gateway, thread, run]);
}
