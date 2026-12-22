import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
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
import { useMemo, useState } from "react";
import { Dialog } from "./dialog.js";
import { matchesThread, maxThreadTitle, titleOf, type Thread } from "./library.js";
import type { ChatController } from "./use-chat.js";
import { threadsOf } from "./workbench.js";

export function ProjectList({
  chat,
  close,
  navigate,
  settings,
}: {
  chat: ChatController;
  close: () => void;
  navigate: () => void;
  settings?: () => void;
}) {
  const t = useTranslations("app");
  const { locale } = useLocale();
  const formats = useMemo(
    () => ({
      time: new Intl.DateTimeFormat(locale, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
      date: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
      full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    }),
    [locale],
  );
  const today = new Date().toDateString();
  const { work, busy, blocked } = chat;
  const { current, projects } = work.desk;
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [actions, setActions] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [remove, setRemove] = useState<Thread | null>(null);
  const [rename, setRename] = useState<Thread | null>(null);
  const all = threadsOf(work.desk);
  const labels = new Map(projects.map((p) => [p.key, p.label]));
  const filter = query.trim().toLowerCase();
  const visible = all.filter(
    (thread) =>
      thread.hidden === hidden &&
      (matchesThread(thread, filter) ||
        labels
          .get(thread.project ?? "")
          ?.toLowerCase()
          .includes(filter)),
  );
  const groups = new Map<string, { label: string; items: Thread[] }>();
  const byProject = grouped && !hidden;
  if (byProject)
    for (const thread of visible) {
      const key = thread.pinned ? "pinned" : (thread.project ?? "scratch");
      const label = thread.pinned ? t("studio.pinned") : (labels.get(key) ?? t("studio.scratch"));
      if (!groups.has(key)) groups.set(key, { label, items: [] });
      groups.get(key)!.items.push(thread);
    }
  if (byProject && work.project && !groups.has(work.project.key) && !query)
    groups.set(work.project.key, { label: work.project.label, items: [] });

  function row(thread: Thread) {
    const selected = thread.id === current.id;
    const title = titleOf(thread) || t("newChat");
    const last = thread.messages.at(-1)?.text || thread.tasks.at(-1)?.goal;
    const preview = last && last !== title ? last.slice(0, 160).replace(/\s+/g, " ").trim() : "";
    const project = labels.get(thread.project ?? "");
    const date = new Date(thread.updated);
    const updated = date.toDateString() === today ? formats.time : formats.date;
    const open = actions === thread.id;
    function patch(properties: Partial<Thread>) {
      work.editThread(thread.id, (t) => ({ ...t, ...properties }));
      setActions(null);
    }
    return (
      <li key={thread.id} className="group">
        <div
          className={
            "relative flex min-w-0 items-center rounded-lg " +
            (selected ? "bg-ink/7" : "hover:bg-hover focus-within:bg-hover")
          }
        >
          <button
            className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-2.5 text-left focus-visible:-outline-offset-1 disabled:opacity-60"
            aria-label={title}
            title={title}
            aria-current={selected ? "page" : undefined}
            disabled={!selected && (busy || blocked)}
            onClick={() => {
              void chat.openThread(thread);
              navigate();
            }}
          >
            <span className="mt-0.5 grid size-4 shrink-0 place-items-center text-secondary [&>svg]:size-[15px]">
              {thread.unread ? (
                <span
                  role="img"
                  aria-label={t("studio.unread")}
                  className="mx-1 size-1.5 shrink-0 rounded-full bg-accent"
                />
              ) : selected && busy ? (
                <Circle className="text-accent motion-safe:animate-pulse" />
              ) : thread.pinned ? (
                <Pin aria-label={t("studio.pinned")} />
              ) : (
                <MessageCircle />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[13px]/5 font-medium">{title}</span>
                {Number.isFinite(date.getTime()) && (
                  <time
                    className="shrink-0 text-[11px] text-secondary tabular-nums"
                    dateTime={date.toISOString()}
                    title={formats.full.format(date)}
                  >
                    {updated.format(date)}
                  </time>
                )}
              </span>
              <span className="mt-0.5 block truncate pr-6 text-xs/4.5 text-secondary">
                {!byProject && project && preview && <span>{project} · </span>}
                {preview || project || t("studio.scratch")}
              </span>
            </span>
          </button>
          <button
            aria-expanded={open}
            aria-label={t("studio.more")}
            className={
              "tool absolute right-0.5 bottom-0.5 px-1.5 " +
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
              onClick={() => setRename({ ...thread, title: title.slice(0, maxThreadTitle) })}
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
        <h2>{t(hidden ? "studio.hidden" : "studio.history")}</h2>
        <button
          className="tool"
          aria-label={t("studio.search")}
          aria-expanded={search}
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
      <div className="shrink-0 px-2.5">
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
          <div className="mb-2 flex items-center gap-1.5">
            <div className="flex min-w-0 flex-1 rounded-lg bg-ink/5 p-0.5">
              {[false, true].map((projects) => (
                <button
                  key={String(projects)}
                  aria-pressed={projects === grouped}
                  className="min-w-0 flex-1 truncate rounded-md py-1 text-xs/5 text-secondary aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-ink aria-pressed:shadow-xs"
                  onClick={() => {
                    setGrouped(projects);
                    setActions(null);
                  }}
                >
                  {t(projects ? "studio.projects" : "studio.recent")}
                </button>
              ))}
            </div>
            <button
              className="tool shrink-0 px-1.5"
              aria-label={t("studio.newProject")}
              title={t("studio.newProject")}
              disabled={busy || blocked}
              onClick={() => {
                void chat.reset("choose");
                navigate();
              }}
            >
              <FolderPlus />
            </button>
          </div>
        )}
      </div>
      <div className="studio-body overflow-x-hidden px-2.5 pb-3">
        <nav aria-label={t("studio.history")} className="space-y-3">
          {!byProject && visible.length > 0 && (
            <>
              {visible[0]?.pinned && (
                <section>
                  <h3 className="studio-section px-2 py-1">{t("studio.pinned")}</h3>
                  <ul className="space-y-1">
                    {visible.filter((thread) => thread.pinned).map(row)}
                  </ul>
                </section>
              )}
              {!visible.at(-1)?.pinned && (
                <ul
                  className={"space-y-1 " + (visible[0]?.pinned ? "border-t border-line pt-2" : "")}
                >
                  {visible.filter((thread) => !thread.pinned).map(row)}
                </ul>
              )}
            </>
          )}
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
          {!groups.size && !visible.length && (
            <p className="studio-note px-2 py-5">
              {t(
                work.storage.status === "opening"
                  ? "studio.loadingHistory"
                  : query
                    ? "studio.noResults"
                    : "studio.noHistory",
              )}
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
            {t(hidden ? "studio.history" : "studio.hidden")}
          </button>
        )}
        {settings ? (
          <button
            className="studio-row w-full text-xs text-secondary"
            onClick={settings}
            title={t("studio.historyLabel")}
            aria-haspopup="dialog"
          >
            <span
              className={
                "size-1.5 shrink-0 rounded-full " +
                (work.storage.enabled || work.storage.status === "error"
                  ? "bg-accent"
                  : "bg-secondary/60")
              }
            />
            {t(
              work.storage.status === "error"
                ? "studio.saveFailed"
                : work.storage.status === "saving"
                  ? "studio.saving"
                  : work.storage.enabled
                    ? "studio.saved"
                    : "studio.windowOnly",
            )}
            {!work.storage.enabled && work.storage.status === "saved" && (
              <span className="ml-auto font-medium text-ink">{t("studio.manageSaving")}</span>
            )}
          </button>
        ) : (
          <p className="studio-note px-2">{t("studio.windowOnly")}</p>
        )}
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
              maxLength={maxThreadTitle}
              value={rename.title}
              onChange={(e) => setRename({ ...rename, title: e.target.value })}
            />
            <div className="flex justify-end gap-2">
              <button type="button" className="tool" onClick={() => setRename(null)}>
                {t("studio.cancel")}
              </button>
              <button className="studio-primary" disabled={!rename.title.trim()}>
                {t("studio.save")}
              </button>
            </div>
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
