import { useEffect, useRef, useState } from "react";
import type { ConversationClient } from "../chat/bridge";
import type { ConversationSummary, RunStatus } from "../chat/types";

const BACKGROUND_REFRESH_MS = 3000;
const PAGE_SIZE = 50;
export function useConversationList(
  gateway: ConversationClient,
  selected: string | undefined,
  status: RunStatus | undefined,
  report: (message: string | null) => void,
  setPendingFiles: (count: number | null) => void,
) {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const version = useRef(0);
  const [retry, setRetry] = useState(0);
  // Opening an idle thread does not change the sidebar. A running thread has
  // its own subscription and must rejoin the background refresh when we leave.
  const foreground = status ? selected : undefined;
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    async function refresh(background = false) {
      const request = ++version.current;
      try {
        const { items, pendingFiles } = await gateway.listConversations({ limit: PAGE_SIZE });
        if (!alive || request !== version.current) return;
        setItems(items);
        setPendingFiles(pendingFiles ?? null);
        setState("ready");
        if (items.some((item) => item.id !== foreground && item.activeStatus)) {
          timer = window.setTimeout(() => void refresh(true), BACKGROUND_REFRESH_MS);
        }
      } catch {
        if (!alive || request !== version.current) return;
        if (!background) {
          setState("error");
          report("无法读取本地对话，请刷新。");
        } else {
          timer = window.setTimeout(() => void refresh(true), BACKGROUND_REFRESH_MS);
        }
      }
    }
    queueMicrotask(() => {
      if (alive) void refresh();
    });
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [gateway, report, foreground, status, retry, setPendingFiles]);
  function include(created: ConversationSummary) {
    version.current++;
    setItems((prev) => {
      const items = prev.filter((item) => item.id !== created.id);
      const at = items.findIndex((item) => !item.pinnedAt);
      items.splice(at < 0 ? items.length : at, 0, created);
      return items.slice(0, PAGE_SIZE);
    });
    setState("ready");
    if (state !== "ready" || items.some((item) => item.activeStatus)) reloadList();
  }
  function forget(ids: Set<string>) {
    version.current++;
    setItems((prev) => prev.filter((item) => !ids.has(item.id)));
    if (items.length >= PAGE_SIZE || items.some((item) => item.activeStatus)) reloadList();
  }
  function reloadList() {
    report(null);
    setRetry((n) => n + 1);
  }
  return { items, state, reloadList, include, forget };
}
