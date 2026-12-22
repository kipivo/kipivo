import { useTranslations } from "@kipivo/i18n/desktop";
import {
  Activity,
  History,
  PanelRight,
  PanelRightClose,
  Search,
  Settings as SettingsIcon,
} from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { isDesktop, isDesktopWeb } from "../../lib/runtime.js";
import { Changes, ProjectMemory } from "./changes.js";
import { Palette, type Tab } from "./command-palette.js";
import { Drawer } from "./dialog.js";
import { ProjectList } from "./project-list.js";
import type { Proposal } from "./proposals.js";
import { ReviewDialog } from "./review.js";
import { Settings } from "./settings.js";
import { attentionCount, TaskList } from "./task-list.js";
import { UsageReadout } from "./usage-readout.js";
import type { ChatController } from "./use-chat.js";
import { useSettingsHost } from "./use-settings.js";

function useWidth(min: number) {
  const [query] = useState(() => window.matchMedia("(min-width: " + min + "px)"));
  const [wide, setWide] = useState(query.matches);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function change() {
      // Replacing a sidebar with a modal drawer would unmount any open
      // editor inside it. Apply the latest width as soon as the editor closes.
      const editor = document.querySelector("dialog[open]:not(.studio-left,.studio-right)");
      if (editor) editor.addEventListener("close", change, { once: true, signal });
      else setWide(query.matches);
    }
    query.addEventListener("change", change, { signal });
    return () => controller.abort();
  }, [query]);
  return wide;
}

const labels = { changes: "changes.title", tasks: "tasks.title", memory: "memory.title" } as const;
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

export function useWorkspacePanels(chat: ChatController, manageProviders: () => void) {
  const t = useTranslations("app");
  const wide = useWidth(840);
  const inspectorWide = useWidth(960);
  const both = useWidth(1240);
  const [left, setLeft] = useState<boolean | null>(null);
  const [right, setRight] = useState<Tab | null>(null);
  const [overlay, setOverlay] = useState<"palette" | "settings" | Proposal | null>(null);
  const showLeft = (left ?? wide) && (!right || both);
  const { storage, desk } = chat.work;
  const preferences = useSettingsHost(storage);
  const count = attentionCount(chat) + (chat.background?.attention ?? 0);
  const pending = desk.current.tasks.filter((task) => task.status === "queued").length;
  function show(tab: Tab) {
    setRight(tab);
    if (!wide) setLeft(false);
  }
  function jump(at: number) {
    if (!inspectorWide) setRight(null);
    chat.follow.current = false;
    requestAnimationFrame(() => {
      const article = document.getElementById("message-" + at);
      article?.focus({ preventScroll: true });
      article?.scrollIntoView({ block: "center" });
    });
  }
  function settings() {
    if (!wide) setLeft(false);
    setOverlay(null);
    void preferences.open().then((opened) => {
      if (!opened) setOverlay("settings");
    });
  }
  function close() {
    setOverlay(null);
  }
  const review = useCallback((p: Proposal) => {
    setOverlay(p);
  }, []);

  const openSettings = useEffectEvent(settings);
  useEffect(() => {
    if (!isDesktop) return;
    function keydown(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        !(e.ctrlKey || e.metaKey) ||
        (e.key.toLowerCase() !== "k" && e.key !== ",") ||
        (e.target instanceof Element && e.target.closest(".xterm"))
      )
        return;
      if (document.querySelector("dialog[open]") && overlay !== "palette") return;
      e.preventDefault();
      if (e.key === ",") openSettings();
      else setOverlay(overlay === "palette" ? null : "palette");
    }
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [overlay]);

  const hasHistory = isDesktop || isDesktopWeb;
  const sidebar = hasHistory && showLeft && (
    <Drawer title={t("studio.history")} modal={!wide} side="left" close={() => setLeft(false)}>
      <ProjectList
        chat={chat}
        close={() => setLeft(false)}
        navigate={() => {
          if (!wide) setLeft(false);
        }}
        settings={isDesktop ? settings : undefined}
      />
    </Drawer>
  );
  const inspector = isDesktop && right && (
    <Drawer
      title={t("studio.details")}
      modal={!inspectorWide}
      side="right"
      close={() => setRight(null)}
    >
      <div className="studio-top">
        <h2 className="truncate">{chat.work.project?.label ?? t("studio.details")}</h2>
        <button className="tool" aria-label={t("studio.close")} onClick={() => setRight(null)}>
          <PanelRightClose />
        </button>
      </div>
      <div className="flex gap-1 border-b border-line px-3 pb-2">
        {(["changes", "tasks", "memory"] as const).map((tab) => (
          <button
            className="tool min-w-0 px-2 aria-pressed:bg-hover aria-pressed:text-ink"
            key={tab}
            aria-pressed={right === tab}
            onClick={() => show(tab)}
          >
            <span className="truncate">{t(labels[tab])}</span>
          </button>
        ))}
      </div>
      <div className="studio-body text-[13px]" key={right + desk.current.id}>
        {right === "tasks" ? (
          <TaskList chat={chat} jump={jump} review={review} settings={manageProviders} />
        ) : right === "changes" ? (
          <Changes chat={chat} review={review} />
        ) : (
          <ProjectMemory chat={chat} />
        )}
        {chat.kind === "kipivo" && chat.transcript.usage && (
          <div className="mx-4 border-t border-line py-4">
            <UsageReadout usage={chat.transcript.usage} />
          </div>
        )}
      </div>
    </Drawer>
  );

  const dialogs =
    overlay === "palette" ? (
      <Palette chat={chat} show={show} jump={jump} settings={settings} close={close} />
    ) : overlay === "settings" ? (
      <Settings storage={storage} failed={preferences.failed} close={close} />
    ) : overlay && chat.work.project ? (
      <ReviewDialog
        project={chat.work.project.key}
        proposal={overlay}
        close={close}
        decide={(result) => {
          const updated = Date.now();
          chat.work.editCurrent((thread) => ({
            ...thread,
            updated,
            decisions: { ...thread.decisions, [overlay.key]: result },
          }));
          close();
        }}
      />
    ) : null;

  const toggle = hasHistory && !showLeft && (
    <button
      className="tool"
      title={t("studio.sidebar")}
      aria-label={t("studio.sidebar")}
      onClick={() => {
        if (!both) setRight(null);
        setLeft(true);
      }}
    >
      <History />
      <span className="hidden min-[590px]:inline">{t("studio.history")}</span>
    </button>
  );
  const tools = isDesktop && (
    <>
      <button
        className="tool"
        title={t("studio.command") + " (" + shortcut + ")"}
        aria-label={t("studio.command")}
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => setOverlay("palette")}
      >
        <Search />
        <kbd className="studio-key studio-shortcut">{shortcut}</kbd>
      </button>
      <button
        className="tool relative"
        aria-label={t("tasks.activity")}
        title={t("tasks.activity")}
        aria-pressed={right === "tasks"}
        onClick={() => (right === "tasks" ? setRight(null) : show("tasks"))}
      >
        <Activity
          className={
            chat.busy || chat.background?.active ? "text-accent motion-safe:animate-pulse" : ""
          }
        />
        {count > 0 && (
          <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-accent" />
        )}
      </button>
    </>
  );
  const trailing = isDesktop && (
    <>
      <button
        className="tool"
        aria-label={t("studio.settings")}
        title={
          t("studio.settings") + " (" + (/Mac/.test(navigator.platform) ? "⌘," : "Ctrl+,") + ")"
        }
        onClick={settings}
      >
        <SettingsIcon />
      </button>
      <button
        className="tool"
        aria-label={t("studio.details")}
        title={t("studio.details")}
        aria-expanded={!!right}
        onClick={() => (right ? setRight(null) : show("changes"))}
      >
        <PanelRight />
      </button>
    </>
  );
  const status = isDesktop && (
    <div className="flex max-w-full flex-none flex-wrap justify-center gap-1 px-3 text-xs empty:hidden">
      {storage.status === "error" && (
        <button className="studio-chip text-accent" onClick={settings}>
          {t("studio.saveError")}
        </button>
      )}
      {storage.partial && (
        <button type="button" className="studio-chip text-accent" onClick={storage.dismissPartial}>
          {t("studio.partialHistory")}
        </button>
      )}
      {chat.detached && (
        <button
          className="studio-chip text-accent"
          disabled={chat.busy || chat.blocked}
          onClick={() => void chat.reset("choose")}
        >
          {t("studio.reconnect")}
        </button>
      )}
      {!!chat.background?.active && (
        <button className="studio-chip" onClick={() => show("tasks")}>
          {t("background.title")} · {chat.background.active}
        </button>
      )}
      {!!pending && (
        <button className="studio-chip" onClick={() => show("tasks")}>
          {desk.paused ? t("tasks.paused") : t("tasks.count", { count: pending })}
        </button>
      )}
      {count > 0 && (
        <button className="studio-chip text-accent" onClick={() => show("tasks")}>
          {t("tasks.attention")} · {count}
        </button>
      )}
    </div>
  );
  return { sidebar, inspector, toggle, tools, trailing, dialogs, status, review };
}
