import { useTranslations } from "@kipivo/i18n/desktop";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Circle,
  Ellipsis,
  Folder,
  FolderPlus,
  MessageCircle,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { Dialog } from "./dialog.tsx";
import { matchesThread, titleOf, type Thread } from "./library.ts";
import type { ChatController } from "./use-chat.ts";
import { threadsOf } from "./workbench.ts";

export function ProjectList({
  chat,
  close,
  navigate,
  settings,
}: {
  chat: ChatController;
  close: () => void;
  navigate: () => void;
  settings: () => void;
}) {
  const t = useTranslations("app");
  const { work, busy, blocked } = chat;
  const { current, projects } = work.desk;
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [actions, setActions] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [remove, setRemove] = useState<Thread | null>(null);
  const [rename, setRename] = useState<Thread | null>(null);
  const all = threadsOf(work.desk);
  const visible = all.filter((row) => row.hidden === hidden);
  const groups = new Map<string, { label: string; items: Thread[] }>();
  for (const thread of visible) {
    const project = projects.find((p) => p.key === thread.project);
    if (
      !matchesThread(thread, query) &&
      !project?.label.toLowerCase().includes(query.trim().toLowerCase())
    )
      continue;
    const key = thread.pinned ? "pinned" : (thread.project ?? "scratch");
    const label = thread.pinned ? t("studio.pinned") : (project?.label ?? t("studio.scratch"));
    if (!groups.has(key)) groups.set(key, { label, items: [] });
    groups.get(key)!.items.push(thread);
  }
  if (work.project && !groups.has(work.project.key) && !hidden && !query)
    groups.set(work.project.key, { label: work.project.label, items: [] });

  function row(thread: Thread) {
    const selected = thread.id === current.id;
    const title = titleOf(thread) || t("newChat");
    const open = actions === thread.id;
    function patch(properties: Partial<Thread>) {
      work.editThread(thread.id, (t) => ({ ...t, ...properties }));
      setActions(null);
    }
    return (
      <li key={thread.id} className="group">
        <div
          className={
            "flex min-w-0 items-center rounded-lg " +
            (selected ? "bg-ink/7" : "hover:bg-hover focus-within:bg-hover")
          }
        >
          <button
            className="studio-row min-w-0 flex-1"
            title={title}
            aria-current={selected ? "page" : undefined}
            disabled={!selected && (busy || blocked)}
            onClick={() => {
              void chat.openThread(thread);
              navigate();
            }}
          >
            {thread.unread ? (
              <span
                role="img"
                aria-label={t("studio.unread")}
                className="mx-1 size-1.5 shrink-0 rounded-full bg-accent"
              />
            ) : selected && busy ? (
              <Circle className="text-accent motion-safe:animate-pulse" />
            ) : (
              <MessageCircle className="text-secondary" />
            )}
            <span className="truncate">{title}</span>
          </button>
          <button
            aria-expanded={open}
            aria-label={t("studio.more")}
            className={
              "tool px-1.5 " +
              (open ? "" : "opacity-50 group-hover:opacity-100 focus-visible:opacity-100")
            }
            onClick={() => setActions(open ? null : thread.id)}
          >
            <Ellipsis />
          </button>
        </div>
        {open && (
          <div
            className="mt-1 mb-2 ml-3 border-l border-line pl-1.5"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setActions(null);
                event.stopPropagation();
              }
            }}
          >
            <button className="studio-row" onClick={() => patch({ pinned: !thread.pinned })}>
              {thread.pinned ? <PinOff /> : <Pin />}
              {t(thread.pinned ? "studio.unpin" : "studio.pin")}
            </button>
            <button
              className="studio-row"
              onClick={() => setRename({ ...thread, title: title.slice(0, 90) })}
            >
              <Pencil />
              {t("studio.rename")}
            </button>
            {!selected && (
              <button className="studio-row" onClick={() => patch({ unread: !thread.unread })}>
                <Circle />
                {t(thread.unread ? "studio.markRead" : "studio.markUnread")}
              </button>
            )}
            <button className="studio-row" onClick={() => patch({ hidden: !thread.hidden })}>
              {thread.hidden ? <ArchiveRestore /> : <Archive />}
              {t(thread.hidden ? "studio.unhide" : "studio.hide")}
            </button>
            <button
              className="studio-row text-accent"
              disabled={selected && (busy || blocked)}
              onClick={() => setRemove(thread)}
            >
              <Trash2 />
              {t("studio.remove")}
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      <div className="studio-top">
        <h2>{t(hidden ? "studio.hidden" : "studio.projects")}</h2>
        <button
          className="tool"
          aria-label={t("studio.search")}
          onClick={() => {
            setSearch(!search);
            setQuery("");
          }}
        >
          <Search />
        </button>
        <button className="tool" aria-label={t("studio.close")} onClick={close}>
          <PanelLeftClose />
        </button>
      </div>
      <div className="studio-body px-2.5 pb-3">
        {search && (
          <div className="relative my-2">
            <input
              className="studio-input pr-7"
              autoFocus
              aria-label={t("studio.search")}
              placeholder={t("studio.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              className="absolute top-2.5 right-2"
              aria-label={t("studio.clear")}
              onClick={() => {
                setQuery("");
                setSearch(false);
              }}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {!hidden && (
          <button
            className="studio-row mb-2 text-secondary"
            disabled={busy || blocked}
            onClick={() => {
              void chat.reset("choose");
              navigate();
            }}
          >
            <FolderPlus />
            {t("studio.newProject")}
          </button>
        )}
        <nav aria-label={t("studio.history")} className="space-y-3">
          {Array.from(groups, ([key, group]) => {
            const folded = !query && collapsed.has(key);
            return (
              <section key={key}>
                <div className="flex items-center text-secondary">
                  <button
                    className="studio-row min-w-0 flex-1 text-xs font-medium"
                    aria-label={t("studio.projects") + " · " + group.label}
                    aria-expanded={!folded}
                    onClick={() => {
                      const next = new Set(collapsed);
                      if (folded) next.delete(key);
                      else next.add(key);
                      setCollapsed(next);
                    }}
                  >
                    {key === "pinned" ? <Pin /> : <Folder />}
                    <span className="truncate">{group.label}</span>
                    <ChevronDown className={folded ? "-rotate-90" : ""} />
                  </button>
                  {key !== "pinned" && key !== "scratch" && (
                    <button
                      aria-label={t("studio.newInProject")}
                      className="tool px-1.5"
                      disabled={busy || blocked}
                      onClick={() => {
                        void chat.startIn(key);
                        navigate();
                      }}
                    >
                      <Plus />
                    </button>
                  )}
                </div>
                {!folded && <ul>{group.items.map(row)}</ul>}
                {!folded && !group.items.length && (
                  <p className="studio-note px-2 py-1">{t("studio.emptyProject")}</p>
                )}
              </section>
            );
          })}
          {!groups.size && (
            <p className="studio-note px-2 py-5">
              {t(query ? "studio.noResults" : "studio.noHistory")}
            </p>
          )}
        </nav>
      </div>
      <div className="space-y-1 border-t border-line p-2.5">
        {(hidden || all.some((t) => t.hidden)) && (
          <button
            className="studio-row"
            onClick={() => {
              setHidden(!hidden);
              setQuery("");
            }}
          >
            {hidden ? <Folder /> : <Archive />}
            {t(hidden ? "studio.projects" : "studio.hidden")}
          </button>
        )}
        <button className="studio-row text-xs text-secondary" onClick={settings}>
          <span
            className={
              "size-1.5 shrink-0 rounded-full " +
              (work.storage.enabled ? "bg-accent" : "bg-secondary/60")
            }
          />
          {t(work.storage.enabled ? "studio.saved" : "studio.windowOnly")}
        </button>
      </div>
      {rename && (
        <Dialog title={t("studio.rename")} close={() => setRename(null)}>
          <form
            className="space-y-4 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!rename.title.trim()) return;
              work.editThread(rename.id, (thread) => ({ ...thread, title: rename.title.trim() }));
              setRename(null);
              setActions(null);
            }}
          >
            <input
              className="studio-input"
              data-initial
              aria-label={t("studio.rename")}
              maxLength={90}
              value={rename.title}
              onChange={(e) => setRename({ ...rename, title: e.target.value })}
            />
            <button className="studio-primary ml-auto" disabled={!rename.title.trim()}>
              {t("studio.save")}
            </button>
          </form>
        </Dialog>
      )}
      {remove && (
        <Dialog title={t("studio.remove")} close={() => setRemove(null)}>
          <div className="space-y-4 p-5">
            <p>{t("studio.confirmRemove")}</p>
            <div className="flex justify-end gap-2">
              <button className="tool" data-initial onClick={() => setRemove(null)}>
                {t("studio.cancel")}
              </button>
              <button
                className="studio-primary bg-accent text-surface"
                disabled={remove.id === current.id && (busy || blocked)}
                onClick={() => {
                  void chat.removeThread(remove);
                  setRemove(null);
                  setActions(null);
                }}
              >
                {t("studio.remove")}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
