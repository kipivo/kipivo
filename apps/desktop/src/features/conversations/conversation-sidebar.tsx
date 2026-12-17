import { chatClient } from "../chat/bridge";
import { useLatestRead } from "../../lib/useLatestRead";
import { useState } from "react";
import { Check, CheckSquare, Pencil, Pin, PinOff, Trash2, X } from "@kipivo/ui/icons";
import type { SearchHit } from "../../mygo.gen";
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
  handleRename,
  handleTogglePin,
  handleBulkDelete,
  create,
}: {
  items: ConversationSummary[];
  selectedId?: string;
  botId: string;
  busy: boolean;
  handleOpen: (id: string) => void;
  handleDelete: (id: string) => void;
  handleRename: (id: string, title: string) => Promise<boolean>;
  handleTogglePin: (id: string, pinned: boolean) => Promise<void>;
  handleBulkDelete: (
    ids: string[],
  ) => Promise<{ deletedIds: string[]; skippedActiveIds: string[] } | null>;
  create: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const search = useLatestRead();
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const [manageMode, setManageMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  async function handleSearch() {
    const signal = search.start();
    const q = searchQuery.trim();
    if (!q || !botId) {
      setSearchHits(null);
      return;
    }
    setErrorMessage(null);
    try {
      const hits = await chatClient.query(
        "messages.search",
        {
          query: q,
          botId,
          limit: SEARCH_LIMIT,
        },
        signal,
      );
      if (!signal.aborted) setSearchHits(hits ?? []);
    } catch (error) {
      if (!signal.aborted) setErrorMessage(formatAppError(error, "本地搜索失败"));
    }
  }

  function startRename(item: ConversationSummary) {
    setRenamingId(item.id);
    setRenameDraft(item.title || "");
    setNoticeMessage(null);
  }

  function cancelRename() {
    setRenamingId(null);
    setRenameDraft("");
  }

  async function submitRename(id: string) {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      cancelRename();
      return;
    }
    const ok = await handleRename(id, trimmed);
    if (ok) {
      cancelRename();
    }
  }

  function toggleManageMode() {
    setManageMode((prev) => !prev);
    setSelectedIds(new Set());
    setNoticeMessage(null);
    cancelRename();
  }

  function toggleChecked(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const validSelectedIds = items.filter((item) => selectedIds.has(item.id)).map((item) => item.id);
  const allSelected = items.length > 0 && validSelectedIds.length === items.length;

  async function runBulkDelete() {
    if (validSelectedIds.length === 0) return;
    setNoticeMessage(null);
    const result = await handleBulkDelete(validSelectedIds);
    if (!result) return;
    setSelectedIds(new Set());
    if (result.deletedIds.length === 0 && result.skippedActiveIds.length > 0) {
      setNoticeMessage(`${result.skippedActiveIds.length} 条运行中对话已跳过。`);
    } else if (result.skippedActiveIds.length > 0) {
      setNoticeMessage(
        `已清理 ${result.deletedIds.length} 条对话，${result.skippedActiveIds.length} 条运行中已跳过。`,
      );
    } else {
      setNoticeMessage(`已清理 ${result.deletedIds.length} 条对话。`);
    }
    if (result.deletedIds.length === items.length) {
      setManageMode(false);
    }
  }

  return (
    <nav className="flex h-full min-h-0 flex-col p-3 text-left">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={create}
          disabled={busy}
          className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-left text-sm font-medium text-ink shadow-sm"
        >
          ＋　新建对话
        </button>
        {items.length > 0 && (
          <button
            type="button"
            disabled={busy}
            title={manageMode ? "退出批量管理" : "批量管理对话"}
            aria-label={manageMode ? "退出批量管理" : "批量管理对话"}
            onClick={toggleManageMode}
            className={`shrink-0 rounded-xl border px-2.5 py-2 text-xs ${
              manageMode
                ? "border-accent bg-hover font-medium text-ink"
                : "border-line bg-surface text-secondary hover:text-ink"
            }`}
          >
            {manageMode ? "完成" : <CheckSquare size={15} />}
          </button>
        )}
      </div>

      {manageMode && items.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 py-2 text-[11px]">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setSelectedIds(allSelected ? new Set() : new Set(items.map((item) => item.id)))
            }
            className="rounded px-1.5 py-0.5 text-secondary hover:bg-hover hover:text-ink"
          >
            {allSelected ? "取消全选" : "全选"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setSelectedIds(new Set(items.filter((item) => !item.pinnedAt).map((item) => item.id)))
            }
            className="rounded px-1.5 py-0.5 text-secondary hover:bg-hover hover:text-ink"
          >
            选未置顶
          </button>
          <button
            type="button"
            disabled={busy || validSelectedIds.length === 0}
            onClick={() => void runBulkDelete()}
            className="ml-auto flex items-center gap-1 rounded bg-accent/10 px-2 py-0.5 font-medium text-accent disabled:opacity-40"
          >
            <Trash2 size={12} />
            删除 ({validSelectedIds.length})
          </button>
        </div>
      )}

      {errorMessage && (
        <p role="alert" className="mt-2 text-xs text-accent">
          {errorMessage}
        </p>
      )}
      {noticeMessage && (
        <output className="mt-2 block text-xs text-secondary">{noticeMessage}</output>
      )}

      <div className="mt-3 min-h-0 space-y-2 overflow-y-auto">
        <div className="flex gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => {
              search.cancel();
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
          {items.map((item) => {
            const isPinned = Boolean(item.pinnedAt);
            const isRenaming = renamingId === item.id;
            const isChecked = selectedIds.has(item.id);

            return (
              <li
                key={item.id}
                data-selected={item.id === selectedId}
                className="group flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 data-[selected=true]:bg-hover"
              >
                {manageMode ? (
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={busy}
                      onChange={() => toggleChecked(item.id)}
                      className="shrink-0 accent-ink"
                    />
                    {isPinned && <Pin size={11} className="shrink-0 text-accent" />}
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">
                      {item.title || "未命名对话"}
                    </span>
                  </label>
                ) : isRenaming ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <input
                      type="text"
                      value={renameDraft}
                      aria-label="重命名对话标题"
                      disabled={busy}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void submitRename(item.id);
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          cancelRename();
                        }
                      }}
                      className="min-w-0 flex-1 rounded border border-accent bg-surface px-1.5 py-0.5 text-xs text-ink outline-none"
                    />
                    <button
                      type="button"
                      disabled={busy || !renameDraft.trim()}
                      title="保存标题"
                      aria-label="保存标题"
                      onClick={() => void submitRename(item.id)}
                      className="shrink-0 rounded p-0.5 text-ink hover:bg-hover disabled:opacity-40"
                    >
                      <Check size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      title="取消重命名"
                      aria-label="取消重命名"
                      onClick={cancelRename}
                      className="shrink-0 rounded p-0.5 text-secondary hover:bg-hover hover:text-ink"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleOpen(item.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-ink hover:text-accent"
                    >
                      {isPinned && <Pin size={11} className="shrink-0 text-accent" />}
                      <span className="truncate">{item.title || "未命名对话"}</span>
                    </button>
                    {item.activeStatus && (
                      <span className="shrink-0 text-[11px] text-accent">
                        {item.activeStatus === "waiting_approval" ? "待批准" : "生成中"}
                      </span>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        disabled={busy}
                        title={isPinned ? "取消置顶" : "置顶对话"}
                        aria-label={isPinned ? "取消置顶" : "置顶对话"}
                        onClick={() => void handleTogglePin(item.id, !isPinned)}
                        className={`rounded p-1 hover:bg-hover ${
                          isPinned ? "text-accent" : "text-secondary hover:text-ink"
                        }`}
                      >
                        {isPinned ? <PinOff size={12} /> : <Pin size={12} />}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title="重命名对话"
                        aria-label="重命名对话"
                        onClick={() => startRename(item)}
                        className="rounded p-1 text-secondary hover:bg-hover hover:text-ink"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title="删除对话"
                        aria-label="删除对话"
                        onClick={() => void handleDelete(item.id)}
                        className="rounded p-1 text-secondary hover:bg-hover hover:text-accent"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
