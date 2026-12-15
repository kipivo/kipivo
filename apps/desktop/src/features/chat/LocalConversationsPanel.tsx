import { useCallback, useEffect, useMemo, useState } from "react";
import { createMyGoConversationClient, isNotFoundError, type ConversationClient } from "./bridge";
import type { ConversationSnapshot, ConversationSummary } from "./types";

type LoadState = "loading" | "ready" | "error";

export function LocalConversationsPanel({ client }: { client?: ConversationClient }) {
  const gateway = useMemo(() => client ?? createMyGoConversationClient(), [client]);
  const [state, setState] = useState<LoadState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [selected, setSelected] = useState<ConversationSnapshot | null>(null);
  const [busy, setBusy] = useState(false);

  const reloadList = useCallback(async () => {
    setState("loading");
    setErrorMessage(null);
    try {
      const res = await gateway.listConversations({ limit: 50 });
      setItems(res.items);
      setState("ready");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "无法读取本地对话");
      setState("error");
    }
  }, [gateway]);

  useEffect(() => {
    let active = true;
    gateway.listConversations({ limit: 50 }).then(
      (res) => {
        if (!active) return;
        setItems(res.items);
        setState("ready");
      },
      (error: unknown) => {
        if (!active) return;
        setErrorMessage(error instanceof Error ? error.message : "无法读取本地对话");
        setState("error");
      },
    );
    return () => {
      active = false;
    };
  }, [gateway]);

  async function handleCreate() {
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await gateway.createConversation({ title: "新对话" });
      const snap = await gateway.getConversation(created.id);
      setItems((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setSelected(snap);
      setState("ready");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "创建对话失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleOpen(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const snap = await gateway.getConversation(id);
      setSelected(snap);
    } catch (error) {
      if (isNotFoundError(error)) {
        setSelected(null);
        await reloadList();
        return;
      }
      setErrorMessage(error instanceof Error ? error.message : "无法打开对话");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await gateway.deleteConversation(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      if (selected?.id === id) setSelected(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除对话失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="本地对话"
      className="mx-auto mt-8 w-full max-w-md rounded-2xl border border-line bg-surface p-4 text-left shadow-picker"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-ink">
          {selected ? selected.title || "未命名对话" : "本地对话"}
        </h2>
        <div className="flex items-center gap-2">
          {selected ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelected(null)}
              className="rounded-lg border border-line px-2.5 py-1 text-xs text-secondary hover:text-ink disabled:opacity-50"
            >
              返回列表
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || state === "loading"}
              onClick={() => void handleCreate()}
              className="rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
            >
              新建对话
            </button>
          )}
        </div>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-line bg-hover px-3 py-2 text-xs text-ink"
        >
          <span className="truncate">{errorMessage}</span>
          <button
            type="button"
            onClick={() => void reloadList()}
            className="shrink-0 font-medium text-accent hover:underline"
          >
            重试
          </button>
        </div>
      ) : null}

      {state === "loading" ? (
        <p className="mt-3 text-xs text-secondary">正在读取本地对话…</p>
      ) : selected ? (
        <div className="mt-3 space-y-2">
          {selected.selectedPath.length === 0 ? (
            <p className="text-xs text-secondary">暂无消息记录（发送与流式回复将在下一步接入）。</p>
          ) : (
            <ul className="space-y-2">
              {selected.selectedPath.map((msg) => {
                const body =
                  msg.localEdit ??
                  msg.parts
                    .filter((part) => part.kind === "text")
                    .map((part) => part.content)
                    .join("");
                return (
                  <li key={msg.id} className="rounded-xl border border-line bg-hover px-3 py-2">
                    <div className="flex items-center justify-between text-[11px] text-secondary">
                      <span>{msg.role === "user" ? "我" : "Kipivo"}</span>
                      {msg.localEdit ? <span>本地已编辑</span> : null}
                    </div>
                    <p className="mt-1 text-xs whitespace-pre-wrap text-ink">{body}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : items.length === 0 ? (
        <p className="mt-3 text-xs text-secondary">暂无本地对话，点击“新建对话”开始。</p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 py-2 first:pt-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleOpen(item.id)}
                className="min-w-0 flex-1 truncate text-left text-xs font-medium text-ink hover:text-accent"
              >
                {item.title || "未命名对话"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete(item.id)}
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-ink"
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
