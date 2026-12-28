import { useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import {
  EyeOff,
  Bot,
  CodeXml,
  FolderClock,
  History,
  MessageSquare,
  NotebookPen,
  PanelLeftClose,
  Search,
  Settings2,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { assistantCopyKeys, assistantIds } from "../../app/assistant-presets.js";
import type { Workspace } from "../../app/controller.js";
import { Dialog } from "../../components/dialog.js";
import mark from "../../kipivo.svg";
import { TaskCopies, useWorkspaceSearch } from "./workspace-search.js";

export function Sidebar({ app }: { app: Workspace }) {
  const { state: s, t, query, setQuery, search, busy } = app;
  const hotkeys = useAppHotkeys();
  const formatForDisplay = useFormatForDisplay();
  const [deleting, setDeleting] = useState<number | string>();
  const deletingDraft = typeof deleting === "string";
  const chats = s.chats;
  const global = useWorkspaceSearch(app);
  const accountBadge =
    s.account.status === "signedIn"
      ? s.account.name || t.signedIn
      : s.account.status === "offline"
        ? t.account
        : t.guest;

  return (
    <aside aria-label={t.recent}>
      <div className="sidebar-top drag">
        <button
          className="icon"
          title={t.hideSidebar}
          aria-label={t.hideSidebar}
          onClick={() => app.setSide(false)}
        >
          <PanelLeftClose />
        </button>
      </div>
      <nav>
        <button
          className="create"
          onClick={() => void app.chat("new")}
          disabled={busy}
          data-test="new-chat"
        >
          <SquarePen />
          {t.newChat}
          <kbd>{hotkeys["chat.new"].hotkey && formatForDisplay(hotkeys["chat.new"].hotkey)}</kbd>
        </button>
        <label className="search">
          <Search />
          <input
            aria-label={t.files.everywhere}
            aria-activedescendant={global.active}
            aria-controls={query.trim() ? "global-results" : undefined}
            role="combobox"
            aria-expanded={!!query.trim()}
            maxLength={128}
            ref={search}
            placeholder={t.files.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              global.navigate(e);
              if (e.key === "Escape") {
                e.stopPropagation();
                setQuery("");
                e.currentTarget.blur();
              }
            }}
          />
          {query ? (
            <button
              className="icon small"
              aria-label={t.clear}
              type="button"
              onClick={() => setQuery("")}
            >
              <X />
            </button>
          ) : (
            <kbd>
              {hotkeys["workspace.search"].hotkey &&
                formatForDisplay(hotkeys["workspace.search"].hotkey)}
            </kbd>
          )}
        </label>
      </nav>
      {query.trim() ? (
        global.view
      ) : (
        <>
          <div className="assistant-nav" aria-label={t.assistants}>
            <div className="section-heading">{t.assistants}</div>
            {assistantIds.map((id) => {
              const Icon = id === "project" ? Bot : id === "code" ? CodeXml : FolderClock;
              const copy = assistantCopyKeys[id];
              return (
                <button
                  key={id}
                  type="button"
                  className="assistant-nav-btn"
                  data-active={app.assistantId === id}
                  aria-pressed={app.assistantId === id}
                  disabled={busy}
                  onClick={() => app.selectAssistant(id)}
                >
                  <Icon />
                  <span>{t[copy.label]}</span>
                </button>
              );
            })}
          </div>
          <div className="section-heading">{s.history ? t.currentChats : t.recent}</div>
          <div className="chats">
            {app.drafts.detached.map(([key, d]) => (
              <div className="chat-row draft-row" key={key}>
                <button
                  className="chat-link"
                  disabled={busy}
                  onClick={() => void app.resumeDraft(key)}
                >
                  <NotebookPen />
                  <span>{d.text || d.references[0]?.path || t.newChat}</span>
                  <small>{t.files.unsent}</small>
                </button>
                <button
                  className="icon small delete"
                  disabled={busy}
                  aria-label={t.files.removeDraft}
                  onClick={() => setDeleting(key)}
                >
                  <X />
                </button>
              </div>
            ))}
            {chats.map((chat) => (
              <div className="chat-row" data-active={s.active.id === chat.id} key={chat.id}>
                <button
                  title={chat.title || t.newChat}
                  className="chat-link"
                  aria-current={s.active.id === chat.id}
                  onClick={() => void app.chat("open", chat.id)}
                  disabled={busy}
                >
                  {app.drafts.has(chat) ? (
                    <NotebookPen aria-label={t.files.unsent} />
                  ) : (
                    <MessageSquare />
                  )}
                  <span>{chat.title || t.newChat}</span>
                </button>
                {chat.title && (
                  <button
                    className="icon small delete"
                    disabled={busy}
                    onClick={() => setDeleting(chat.id)}
                    title={t.deleteChat}
                    aria-label={t.deleteChat}
                  >
                    <Trash2 />
                  </button>
                )}
              </div>
            ))}
            {chats.length === 0 && <p className="no-result">{t.noChats}</p>}
            <TaskCopies app={app} />
            {!!s.recent.length && !query && (
              <>
                <div className="section-heading">{t.recentProjects}</div>
                {s.recent.map((p) => (
                  <button
                    key={p.id}
                    className="recent-project"
                    disabled={busy}
                    title={p.name}
                    onClick={() => void app.reopen(p.id)}
                  >
                    <FolderClock />
                    <span>{p.name}</span>
                    <small>{p.count}</small>
                  </button>
                ))}
              </>
            )}
          </div>
        </>
      )}
      <div className="sidebar-bottom">
        {s.historyError && (
          <p className="warning" role="alert">
            {t.storageWarning}{" "}
            <button className="secondary" disabled={busy} onClick={() => void app.history(true)}>
              {t.retry}
            </button>
          </p>
        )}
        <div className="sidebar-footer-row">
          <button
            className="preferences"
            data-test="settings"
            onClick={() => app.openPanel("models")}
            disabled={busy}
          >
            <img alt="" src={mark} />
            <strong>Kipivo</strong>
            <span title={s.account.email || undefined}>{accountBadge}</span>
            <Settings2 aria-label={t.settings} />
          </button>
          <button
            type="button"
            className={s.history ? "icon history-badge" : "history-badge incognito-on"}
            data-test="history"
            role="switch"
            aria-checked={s.history}
            title={s.history ? t.stored : t.ephemeral}
            aria-label={t.history}
            disabled={busy || s.account.status === "offline"}
            onClick={() => void app.history(!s.history)}
          >
            {s.history ? <History /> : <EyeOff />}
            {!s.history && <span>{t.incognitoBadge}</span>}
          </button>
        </div>
      </div>
      {deleting !== undefined && (
        <Dialog
          title={deletingDraft ? t.files.removeDraft : t.deleteChat}
          closeLabel={t.close}
          compact
          close={() => setDeleting(undefined)}
        >
          <div className="modal-body stack">
            <p>{deletingDraft ? t.files.removeDraftBody : t.deleteChatBody}</p>
            <div className="buttons">
              <button className="secondary" onClick={() => setDeleting(undefined)}>
                {t.cancel}
              </button>
              <button
                className="danger"
                onClick={() => {
                  if (deletingDraft) app.drafts.discard(deleting);
                  else void app.chat("delete", deleting);
                  setDeleting(undefined);
                }}
              >
                {t.delete}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </aside>
  );
}
