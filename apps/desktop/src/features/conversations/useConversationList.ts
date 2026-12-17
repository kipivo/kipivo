import { useEffect, useRef, useState } from "react";
import type { ConversationClient } from "../chat/bridge";
import type { ConversationSummary, RunStatus } from "../chat/types";
import { PAGE_SIZE, watchConversationList } from "./conversation-list";

export function useConversationList(
  gateway: ConversationClient,
  selected: string | undefined,
  status: RunStatus | undefined,
  setPendingFiles: (count: number | null) => void,
) {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const reader = useRef<ReturnType<typeof watchConversationList> | null>(null);
  const [retry, setRetry] = useState(0);
  // Opening an idle thread does not change the sidebar. A running thread has
  // its own subscription and must rejoin the background refresh when we leave.
  const foreground = status ? selected : undefined;
  useEffect(() => {
    const subscription = watchConversationList(
      gateway,
      foreground,
      ({ items, pendingFiles }) => {
        setItems(items);
        setPendingFiles(pendingFiles ?? null);
        setState("ready");
      },
      () => setState("error"),
    );
    reader.current = subscription;
    return () => {
      subscription.stop();
      reader.current = null;
    };
  }, [gateway, foreground, status, retry, setPendingFiles]);
  function include(created: ConversationSummary) {
    reader.current?.invalidate();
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
    reader.current?.invalidate();
    setItems((prev) => prev.filter((item) => !ids.has(item.id)));
    if (items.length >= PAGE_SIZE || items.some((item) => item.activeStatus)) reloadList();
  }
  function reloadList() {
    setRetry((n) => n + 1);
  }
  return {
    items,
    state,
    reloadList,
    include,
    forget,
    error: state === "error" ? "无法读取本地对话，请刷新。" : null,
  };
}
