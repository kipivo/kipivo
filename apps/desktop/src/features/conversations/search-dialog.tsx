import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "@kipivo/ui/icons";
import { Chat, type BotView, type SearchHit } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";
import type { ConversationSummary } from "../chat/types";

const SEARCH_LIMIT = 20;
const RECENT_LIMIT = 12;
const SEARCH_DEBOUNCE_MS = 160;

type SearchScope = "all" | "bot";

interface SearchResultRow {
  key: string;
  conversationId: string;
  title: string;
  subtitle: string;
  botName?: string;
}

export function SearchDialog({
  bots,
  currentBotId,
  recentItems,
  onSelectConversation,
  onClose,
}: {
  bots: BotView[];
  currentBotId: string;
  recentItems: ConversationSummary[];
  onSelectConversation: (conversationId: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchStateRef = useRef<{ seq: number; timer: number | null; unmounted: boolean }>({
    seq: 0,
    timer: null,
    unmounted: false,
  });

  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const botNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const bot of bots) {
      map.set(bot.id, bot.name);
    }
    return map;
  }, [bots]);

  useLayoutEffect(() => {
    const el = dialogRef.current!;
    const opener = document.activeElement;
    el.showModal();
    inputRef.current?.focus();
    return () => {
      el.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const state = searchStateRef.current;
    state.unmounted = false;
    return () => {
      state.unmounted = true;
      state.seq++;
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
    };
  }, []);

  function scheduleSearch(nextQuery: string, nextScope: SearchScope, immediate = false) {
    const state = searchStateRef.current;
    if (state.timer !== null) {
      window.clearTimeout(state.timer);
      state.timer = null;
    }
    const q = nextQuery.trim();
    const seq = ++state.seq;
    if (!q) {
      setHits(null);
      setLoading(false);
      setErrorMessage(null);
      setActiveIndex(0);
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    const run = () => {
      state.timer = null;
      void Chat.searchMessages({
        query: q,
        botId: nextScope === "bot" ? currentBotId : "",
        limit: SEARCH_LIMIT,
      }).then(
        (result) => {
          if (state.unmounted || state.seq !== seq) return;
          setHits(result ?? []);
          setLoading(false);
          setActiveIndex(0);
        },
        (error) => {
          if (state.unmounted || state.seq !== seq) return;
          setHits([]);
          setLoading(false);
          setErrorMessage(formatAppError(error, "本地搜索失败"));
        },
      );
    };
    if (immediate) {
      run();
    } else {
      state.timer = window.setTimeout(run, SEARCH_DEBOUNCE_MS);
    }
  }

  function handleQueryChange(nextQuery: string) {
    setQuery(nextQuery);
    scheduleSearch(nextQuery, scope);
  }

  function handleScopeChange(nextScope: SearchScope) {
    setScope(nextScope);
    scheduleSearch(query, nextScope, true);
  }

  const rows: SearchResultRow[] = useMemo(() => {
    if (!query.trim()) {
      return recentItems.slice(0, RECENT_LIMIT).map((item) => ({
        key: `recent-${item.id}`,
        conversationId: item.id,
        title: item.title || "未命名对话",
        subtitle:
          item.activeStatus === "waiting_approval"
            ? "待批准"
            : item.activeStatus
              ? "生成中"
              : "最近对话",
        botName: botNames.get(item.botId),
      }));
    }
    return (hits ?? []).map((hit) => ({
      key: `hit-${hit.messageId}`,
      conversationId: hit.conversationId,
      title: hit.conversationTitle || "未命名对话",
      subtitle: hit.snippet,
      botName: botNames.get(hit.botId),
    }));
  }, [query, recentItems, hits, botNames]);

  const clampedIndex = rows.length > 0 ? Math.min(activeIndex, rows.length - 1) : 0;

  function openRow(row: SearchResultRow) {
    onClose();
    onSelectConversation(row.conversationId);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length > 0) {
        setActiveIndex((prev) => (prev + 1) % rows.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) {
        setActiveIndex((prev) => (prev - 1 + rows.length) % rows.length);
      }
    } else if (event.key === "Enter") {
      const target = rows[clampedIndex];
      if (target) {
        event.preventDefault();
        openRow(target);
      }
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="全局搜索"
      onCancel={onClose}
      className="m-auto mt-[10vh] max-h-[76dvh] w-[min(92vw,580px)] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/25"
    >
      <div className="flex max-h-[76dvh] flex-col text-left">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Search size={16} className="shrink-0 text-secondary" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索全部历史消息或快速切换对话…"
            aria-label="全局搜索消息"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-secondary"
          />
          <button
            type="button"
            aria-label="关闭搜索"
            onClick={onClose}
            className="rounded-full p-1 text-secondary hover:bg-hover hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-xs">
          <fieldset className="flex items-center gap-1.5 border-0 p-0" aria-label="搜索范围">
            <button
              type="button"
              onClick={() => handleScopeChange("all")}
              className={`rounded-full px-2.5 py-0.5 ${
                scope === "all"
                  ? "bg-ink font-medium text-canvas"
                  : "text-secondary hover:bg-hover hover:text-ink"
              }`}
            >
              全部对话
            </button>
            {currentBotId && (
              <button
                type="button"
                onClick={() => handleScopeChange("bot")}
                className={`rounded-full px-2.5 py-0.5 ${
                  scope === "bot"
                    ? "bg-ink font-medium text-canvas"
                    : "text-secondary hover:bg-hover hover:text-ink"
                }`}
              >
                当前 Bot
              </button>
            )}
          </fieldset>
          <span className="text-[11px] text-secondary">
            {loading ? "搜索中…" : query.trim() ? `共 ${rows.length} 条结果` : "最近对话"}
          </span>
        </div>

        {errorMessage && (
          <p role="alert" className="px-4 py-2 text-xs text-accent">
            {errorMessage}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {rows.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-secondary">
              {loading
                ? "正在检索本地历史消息…"
                : query.trim()
                  ? "未找到匹配的历史消息。"
                  : "暂无本地对话。"}
            </p>
          ) : (
            <ul aria-label="搜索结果" className="space-y-1">
              {rows.map((row, index) => {
                const active = index === clampedIndex;
                return (
                  <li key={row.key}>
                    <button
                      type="button"
                      aria-current={active ? "true" : undefined}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => openRow(row)}
                      className={`block w-full rounded-xl px-3 py-2 text-left transition-colors ${
                        active ? "bg-hover text-ink" : "text-ink hover:bg-hover/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium">{row.title}</span>
                        {row.botName && (
                          <span className="shrink-0 rounded-full border border-line px-1.5 py-0.5 text-[10px] text-secondary">
                            {row.botName}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-secondary">{row.subtitle}</p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="flex items-center justify-between border-t border-line px-4 py-2 text-[11px] text-secondary">
          <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
          <span>⌘K 搜索 · ⌘N 新建 · ⌘, 设置</span>
        </footer>
      </div>
    </dialog>
  );
}
