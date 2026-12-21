import { useTranslations } from "@kipivo/i18n/desktop";
import {
  Bot,
  CheckSquare,
  CornerDownLeft,
  FileDiff,
  FolderOpen,
  MessageCircle,
  NotebookPen,
  PenSquare,
  Search,
  Settings,
  TextSearch,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { matchesModel, providerName, selectModel } from "../../lib/agent.ts";
import { Dialog } from "./dialog.tsx";
import { matchesThread, titleOf } from "./library.ts";
import type { ChatController } from "./use-chat.ts";
import { threadsOf } from "./workbench.ts";

export type Tab = "changes" | "tasks" | "memory";
type Entry = {
  group: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  action: () => void;
};

export function Palette({
  chat,
  close,
  settings,
  show,
  jump,
}: {
  chat: ChatController;
  close: () => void;
  settings: () => void;
  show: (tab: Tab) => void;
  jump: (at: number) => void;
}) {
  const t = useTranslations("app");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useId();
  const selected = useRef<HTMLButtonElement>(null);
  const q = query.trim().toLowerCase();
  const { desk } = chat.work;
  const ready = !chat.busy && !chat.blocked;
  const entries: Entry[] = [];
  function command(label: string, icon: LucideIcon, action: () => void) {
    if (label.toLowerCase().includes(q))
      entries.push({ group: t("studio.commands"), label, icon, action });
  }
  if (ready) {
    command(t("newChat"), PenSquare, () => void chat.reset("new"));
    command(t("studio.newProject"), FolderOpen, () => void chat.reset("choose"));
  }
  command(t("changes.title"), FileDiff, () => show("changes"));
  command(t("tasks.title"), CheckSquare, () => show("tasks"));
  command(t("memory.title"), NotebookPen, () => show("memory"));
  command(t("studio.settings"), Settings, settings);
  if (q) {
    for (const [at, m] of chat.transcript.messages.entries()) {
      const pos = m.text.toLowerCase().indexOf(q);
      if (pos === -1) continue;
      entries.push({
        group: t("studio.messages"),
        label: m.text.slice(Math.max(0, pos - 25), pos + 100),
        icon: TextSearch,
        action: () => jump(at),
      });
      if (entries.length >= 25) break;
    }
  }
  if (ready) {
    const projects = desk.projects.filter((project) => project.label.toLowerCase().includes(q));
    for (const project of projects.slice(0, 12)) {
      entries.push({
        group: t("studio.projects"),
        label: project.label,
        detail: t("studio.newInProject"),
        icon: FolderOpen,
        action: () => void chat.startIn(project.key),
      });
    }
    const matching = new Set(projects.map((p) => p.key));
    const threads = threadsOf(desk).filter(
      (th) =>
        th.id !== desk.current.id &&
        !th.hidden &&
        ((th.project && matching.has(th.project)) || matchesThread(th, q)),
    );
    for (const th of threads.slice(0, 12)) {
      entries.push({
        group: t("studio.history"),
        label: titleOf(th),
        detail: desk.projects.find((p) => p.key === th.project)?.label,
        icon: MessageCircle,
        action: () => void chat.openThread(th),
      });
    }
    for (const model of chat.catalog.models) {
      const label = model.name || model.kind;
      const detail = providerName(model);
      if (!matchesModel(model, q, [label, detail])) continue;
      entries.push({
        group: t("studio.models"),
        label,
        detail,
        icon: Bot,
        action: () => chat.changeModel(selectModel(model)),
      });
      if (entries.length >= 100) break;
    }
  }
  const index = entries.length ? Math.min(active, entries.length - 1) : -1;
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [index, query]);
  function run(item: Entry | undefined) {
    if (!item) return;
    close();
    item.action();
  }
  return (
    <Dialog title={t("studio.command")} placement="palette" close={close}>
      <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
        <Search size={18} className="shrink-0 text-secondary" />
        <input
          className="min-w-0 flex-1 text-[15px] outline-none"
          data-initial
          role="combobox"
          aria-label={t("studio.command")}
          placeholder={t("studio.searchAll")}
          value={query}
          aria-expanded="true"
          aria-controls={list}
          aria-activedescendant={index >= 0 ? list + "-" + index : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !entries.length) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive(
                (index + entries.length + (e.key === "ArrowDown" ? 1 : -1)) % entries.length,
              );
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(entries[index]);
            }
          }}
        />
        <button className="studio-key" aria-label={t("studio.close")} onClick={close}>
          Esc
        </button>
      </div>
      <div role="listbox" className="studio-body p-2" id={list} aria-label={t("studio.results")}>
        {entries.map(({ label, icon: Icon, group, detail }, i) => (
          <div key={i} role="presentation">
            {group !== entries[i - 1]?.group && (
              <div className="studio-section px-2 pt-2.5 pb-1">{group}</div>
            )}
            <button
              className="studio-row w-full aria-selected:bg-hover"
              tabIndex={-1}
              ref={index === i ? selected : null}
              role="option"
              id={list + "-" + i}
              aria-selected={index === i}
              onMouseMove={() => setActive(i)}
              onClick={() => run(entries[i])}
            >
              <Icon className="text-secondary" />
              <span className="truncate">{label}</span>
              <span className="ml-auto max-w-[36%] truncate text-xs text-secondary">{detail}</span>
              {index === i && <CornerDownLeft className="text-secondary" />}
            </button>
          </div>
        ))}
        {!entries.length && <p className="studio-note p-5 text-center">{t("studio.noResults")}</p>}
      </div>
    </Dialog>
  );
}
