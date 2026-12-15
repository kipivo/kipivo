import { useEffect, useRef, useState } from "react";
import type { ConversationClient } from "../chat/bridge";
import type { ConversationSummary, RunStatus } from "../chat/types";

const BACKGROUND_REFRESH_MS = 3000;
export function useConversationList(
  gateway: ConversationClient,
  selected: string | undefined,
  status: RunStatus | undefined,
  report: (message: string | null) => void,
) {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const version = useRef(0);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    async function refresh(background = false) {
      const request = ++version.current;
      try {
        const { items } = await gateway.listConversations({ limit: 50 });
        if (!alive || request !== version.current) return;
        setItems(items);
        setState("ready");
        if (items.some((item) => item.id !== selected && item.activeStatus)) {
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
    void refresh();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [gateway, report, selected, status, retry]);
  function include(created: ConversationSummary) {
    version.current++;
    setItems((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
    setState("ready");
  }
  function forget(id: string) {
    version.current++;
    setItems((prev) => prev.filter((item) => item.id !== id));
  }
  function reloadList() {
    report(null);
    setRetry((n) => n + 1);
  }
  return { items, state, reloadList, include, forget };
}
