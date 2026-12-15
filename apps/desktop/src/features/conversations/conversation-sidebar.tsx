import { useState, useRef } from "react";
import { Chat, type SearchHit } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";
import type { ConversationSummary } from "../chat/types";
const SEARCH_LIMIT = 15;
export function ConversationSidebar({
  items,
  selectedId,
  botId,
  busy,
  handleOpen,
  handleDelete,
  create,
}: {
  items: ConversationSummary[];
  selectedId?: string;
  botId: string;
  busy: boolean;
  handleOpen: (id: string) => void;
  handleDelete: (id: string) => void;
  create: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const searchVersion = useRef(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  async function handleSearch() {
    const key = ++searchVersion.current;
    const q = searchQuery.trim();
    if (!q || !botId) {
      setSearchHits(null);
      return;
    }
    setErrorMessage(null);
    try {
      const hits = await Chat.searchMessages({ query: q, botId, limit: SEARCH_LIMIT });
      if (searchVersion.current === key) setSearchHits(hits ?? []);
    } catch (error) {
      setErrorMessage(formatAppError(error, "本地搜索失败"));
    }
  }

  return (
    <nav className="flex h-full min-h-0 flex-col p-3 text-left">
      <button
        type="button"
        onClick={create}
        disabled={busy}
        className="rounded-xl border border-line bg-surface px-3 py-2 text-left text-sm font-medium text-ink shadow-sm"
      >
        ＋　新建对话
      </button>
      {errorMessage && <p role="alert">{errorMessage}</p>}
      <div className="mt-3 min-h-0 space-y-2 overflow-y-auto">
        <div className="flex gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => {
              searchVersion.current++;
              setSearchHits(null);
              setSearchQuery(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void handleSearch();
              }
            }}
            placeholder="搜索当前 Bot…"
            aria-label="搜索本地消息"
            className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <button
            type="button"
            onClick={() => void handleSearch()}
            className="shrink-0 rounded-lg border border-line px-2.5 py-1 text-xs text-secondary hover:text-ink"
          >
            搜索
          </button>
        </div>
        {searchHits !== null ? (
          searchHits.length === 0 ? (
            <p className="text-xs text-secondary">未找到匹配的历史消息。</p>
          ) : (
            <ul className="space-y-1 rounded-xl border border-line bg-hover px-2.5">
              {searchHits.map((hit) => (
                <li key={hit.messageId} className="py-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSearchHits(null);
                      void handleOpen(hit.conversationId);
                    }}
                    className="block w-full text-left"
                  >
                    <div className="text-[11px] font-medium text-ink">
                      {hit.conversationTitle || "未命名对话"}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-secondary">{hit.snippet}</p>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : null}
        <ul className="space-y-1">
          {items.map((item) => (
            <li
              key={item.id}
              data-selected={item.id === selectedId}
              className="rounded-lg px-2 data-[selected=true]:bg-hover flex items-center justify-between gap-2 py-2"
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleOpen(item.id)}
                className="min-w-0 flex-1 truncate text-left text-xs font-medium text-ink hover:text-accent"
              >
                {item.title || "未命名对话"}
              </button>
              {item.activeStatus && (
                <span className="shrink-0 text-[11px] text-accent">
                  {item.activeStatus === "waiting_approval" ? "待批准" : "生成中"}
                </span>
              )}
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
      </div>
    </nav>
  );
}
