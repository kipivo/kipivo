import { useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import {
  CalendarClock,
  Check,
  Cpu,
  Files,
  FolderOpen,
  GitCompareArrows,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  SlidersHorizontal,
  SquarePen,
  SunMoon,
  Undo2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import { settingResults } from "../../app/setting-search.js";
import { Desktop, type ChatHit } from "../../bindings.gen.js";

export type PaletteItem = {
  id: string;
  group: string;
  title: string;
  detail?: string;
  shortcut?: string;
  active?: boolean;
  keywords?: string;
  Icon: typeof Search;
  run: () => void;
};

export function filterPaletteItems(items: PaletteItem[], rawQuery: string): PaletteItem[] {
  const q = rawQuery.trim().toLocaleLowerCase();
  if (!q) return items;
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: { item: PaletteItem; score: number }[] = [];
  for (const item of items) {
    const title = item.title.toLocaleLowerCase();
    const haystack = [item.title, item.detail ?? "", item.group, item.keywords ?? ""]
      .join(" ")
      .toLocaleLowerCase();
    if (!tokens.every((tok) => haystack.includes(tok))) continue;
    let score = 0;
    if (title === q) score += 100;
    else if (title.startsWith(q)) score += 60;
    else if (title.includes(q)) score += 30;
    else score += 10;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.item);
}

export function CommandPalette({ app, close }: { app: Workspace; close: () => void }) {
  const { state: s, t, projectPanel } = app;
  const hotkeys = useAppHotkeys();
  const formatKey = useFormatForDisplay();
  const newChatKey = formatKey(hotkeys["chat.new"].defaultHotkey);
  const openProjectKey = formatKey(hotkeys["project.open"].defaultHotkey);
  const settingsKey = formatKey(hotkeys["settings.open"].defaultHotkey);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [hits, setHits] = useState<ChatHit[]>([]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (!el.open) el.showModal();
    inputRef.current?.focus();
    return () => {
      if (el.open) el.close();
    };
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (!term) {
      setHits([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void Desktop.searchChats(s.revision, term).then(
        (found) => {
          if (alive) setHits(found);
        },
        () => {
          if (alive) setHits([]);
        },
      );
    }, 100);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, s.revision]);

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];
    const commands: PaletteItem[] = [
      {
        id: "cmd:new-chat",
        group: t.paletteCommands,
        title: t.newChat,
        shortcut: newChatKey,
        keywords: "new chat conversation 新建 对话",
        Icon: SquarePen,
        run: () => void app.chat("new"),
      },
      {
        id: "cmd:open-project",
        group: t.paletteCommands,
        title: s.project ? t.switchProject : t.openProject,
        detail: s.project || undefined,
        shortcut: openProjectKey,
        keywords: "project folder workspace 打开 切换 项目",
        Icon: FolderOpen,
        run: () => void app.choose(),
      },
      {
        id: "cmd:settings-models",
        group: t.paletteCommands,
        title: t.manage,
        shortcut: settingsKey,
        keywords: "models provider api key 设置 模型",
        Icon: SlidersHorizontal,
        run: () => app.openPanel("models"),
      },
      {
        id: "cmd:toggle-sidebar",
        group: t.paletteCommands,
        title: t.toggleSidebar,
        keywords: "sidebar panel 侧边栏",
        Icon: PanelLeft,
        run: () => app.setSide(!app.showSide),
      },
      {
        id: "cmd:toggle-inspector",
        group: t.paletteCommands,
        title: t.toggleInspector,
        keywords: "inspector context 上下文",
        Icon: PanelRight,
        run: () => app.toggleInspector(),
      },
      {
        id: "cmd:toggle-theme",
        group: t.paletteCommands,
        title: t.toggleTheme,
        keywords: "theme light dark appearance 主题 浅色 深色",
        Icon: SunMoon,
        run: () => app.setAppearance(app.theme === "dark" ? "light" : "dark"),
      },
    ];
    if (s.project) {
      commands.push(
        {
          id: "cmd:files",
          group: t.paletteCommands,
          title: t.files.title,
          keywords: "files explorer code 文件",
          Icon: Files,
          run: () => projectPanel.files(),
        },
        {
          id: "cmd:changes",
          group: t.paletteCommands,
          title: t.changes,
          keywords: "git diff changes review 变更",
          Icon: GitCompareArrows,
          run: () => app.openOverlay("changes"),
        },
      );
      if (s.lastWrite && !s.lastWrite.undone) {
        const writeId = s.lastWrite.id;
        commands.push({
          id: "cmd:undo-write",
          group: t.paletteCommands,
          title: t.undoWrites,
          detail: s.lastWrite.files.map((f) => f.path).join(", "),
          keywords: "undo revert rollback write 撤销 回滚",
          Icon: Undo2,
          run: () => void app.action((cur) => Desktop.undoWrites(cur.revision, writeId)),
        });
      }
    }
    if (s.account.status !== "offline") {
      commands.push({
        id: "cmd:tasks",
        group: t.paletteCommands,
        title: t.activity,
        keywords: "tasks routines schedule 任务 计划",
        Icon: CalendarClock,
        run: () => app.openOverlay("tasks"),
      });
    }
    list.push(...commands);

    for (const profile of s.profiles) {
      list.push({
        id: "model:" + profile.id,
        group: t.paletteModels,
        title: profile.name || profile.model,
        detail: profile.model,
        active: s.active.source === profile.id,
        keywords: `model provider ${profile.model} ${profile.api} 模型`,
        Icon: Cpu,
        run: () => void app.chat("model", 0, profile.id),
      });
    }
    if (s.external) {
      list.push({
        id: "model:acp",
        group: t.paletteModels,
        title: s.external || t.external,
        detail: t.external,
        active: s.active.source === "acp",
        keywords: "acp external agent 外部",
        Icon: Cpu,
        run: () => void app.chat("model", 0, "acp"),
      });
    }

    const filtered = filterPaletteItems(list, query);

    const term = query.trim();
    const chatItems: PaletteItem[] = [];
    const hitById = new Map(hits.map((h) => [h.id, h]));
    const sourceChats = term ? s.chats : s.chats.slice(0, 6);
    for (const chat of sourceChats) {
      const hit = hitById.get(chat.id);
      const title = chat.title || t.newChat;
      if (term && !hit && !title.toLocaleLowerCase().includes(term.toLocaleLowerCase())) continue;
      chatItems.push({
        id: "chat:" + chat.id,
        group: t.paletteChats,
        title,
        detail: hit?.excerpt,
        active: s.active.id === chat.id,
        Icon: MessageSquare,
        run: () => void app.chat("open", chat.id, "", hit?.message),
      });
    }

    const settingItems: PaletteItem[] = term
      ? settingResults(t, term).map((setting) => ({
          id: "setting:" + setting.panel + ":" + setting.target,
          group: t.settings,
          title: setting.label,
          Icon: Settings2,
          run: () => app.openPanel(setting.panel, setting.target),
        }))
      : [];

    return [...filtered, ...chatItems, ...settingItems];
  }, [app, hits, newChatKey, openProjectKey, projectPanel, query, s, settingsKey, t]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, items.length]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>("[data-selected='true']");
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function execute(item: PaletteItem | undefined) {
    if (!item) return;
    close();
    item.run();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length) setActiveIndex((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) setActiveIndex((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(items[activeIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  }

  let lastGroup = "";
  return (
    <dialog
      ref={dialogRef}
      className="command-palette"
      aria-label={t.commandPalette}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="palette-head">
        <Search />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={t.palettePlaceholder}
          aria-label={t.commandPalette}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="palette-list" ref={listRef} role="listbox" aria-label={t.commandPalette}>
        {items.length === 0 ? (
          <div className="palette-empty">{t.paletteEmpty}</div>
        ) : (
          items.map((item, idx) => {
            const showGroup = item.group !== lastGroup;
            lastGroup = item.group;
            const selected = idx === activeIndex;
            const Icon = item.Icon;
            return (
              <div key={item.id}>
                {showGroup && <div className="palette-group">{item.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-selected={selected}
                  className="palette-item"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                >
                  <Icon />
                  <span className="palette-item-copy">
                    <strong>{item.title}</strong>
                    {item.detail && <small>{item.detail}</small>}
                  </span>
                  {item.active && <Check className="palette-check" />}
                  {item.shortcut && <kbd>{item.shortcut}</kbd>}
                </button>
              </div>
            );
          })
        )}
      </div>
      <div className="palette-foot">
        <span>{t.paletteNavigateHint}</span>
        <span>{t.paletteSelectHint}</span>
        <span>{t.paletteCloseHint}</span>
      </div>
    </dialog>
  );
}
