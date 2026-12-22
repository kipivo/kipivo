import { useTranslations } from "@kipivo/i18n/desktop";
import { ChevronDown, Maximize2, Minimize2, Plus, SquareTerminal, Trash2 } from "lucide-react";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

const TerminalPane = lazy(() => import("./terminal-pane.js"));
const toolbarButton =
  "tool min-h-7.25 rounded-md px-2 py-1 focus-visible:-outline-offset-2 disabled:opacity-40 narrow:px-1.25";

export function useTerminalPanel(enabled: boolean) {
  const t = useTranslations("app");
  const trigger = useRef<HTMLButtonElement>(null);
  const next = useRef(1);
  const [tabs, setTabs] = useState<number[]>([]);
  const [active, setActive] = useState(0);
  const [visible, setVisible] = useState(false);
  const [maximized, setMaximized] = useState(false);

  function add() {
    if (tabs.length >= 4) return;
    const id = next.current++;
    setTabs([...tabs, id]);
    setActive(id);
    setVisible(true);
  }

  function hide() {
    setVisible(false);
    trigger.current?.focus();
  }

  function toggle() {
    if (visible) hide();
    else if (tabs.length) setVisible(true);
    else add();
  }

  function close() {
    const rest = tabs.filter((id) => id !== active);
    setTabs(rest);
    const neighbor = rest[tabs.indexOf(active)] ?? rest.at(-1);
    if (neighbor) setActive(neighbor);
    else {
      hide();
      setMaximized(false);
    }
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.code !== "Backquote" ||
      !event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing ||
      document.querySelector("dialog[open]")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) toggle();
  });
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);

  if (!enabled) return null;
  return {
    visible,
    maximized,
    toggle: (
      <button
        ref={trigger}
        className="tool aria-expanded:bg-hover aria-expanded:text-ink"
        title={t("terminal.toggle")}
        aria-label={t("terminal.label")}
        aria-expanded={visible}
        aria-controls="terminal-panel"
        aria-keyshortcuts="Control+`"
        onClick={toggle}
      >
        <SquareTerminal />
      </button>
    ),
    panel: (
      <section
        id="terminal-panel"
        className={`flex min-h-0 flex-col border-t border-line bg-canvas ${maximized ? "flex-1" : "flex-[0_0_clamp(164px,42dvh,460px)]"}`}
        aria-label={t("terminal.label")}
        hidden={!visible}
      >
        <div className="flex items-center gap-0.75 px-3 py-1.25 narrow:gap-px narrow:px-1.25">
          <div
            className="flex min-w-0 items-center gap-0.75 overflow-x-auto [scrollbar-width:none]"
            role="group"
            aria-label={t("terminal.label")}
          >
            {tabs.map((id) => (
              <button
                className={`${toolbarButton} aria-pressed:bg-hover aria-pressed:text-ink aria-pressed:[&_svg]:text-accent narrow:min-w-6.75 narrow:justify-center narrow:aria-pressed:text-accent`}
                key={id}
                aria-pressed={active === id}
                aria-label={t("terminal.tab", { number: String(id) })}
                onClick={() => setActive(id)}
              >
                <SquareTerminal className="narrow:hidden" />
                {id}
              </button>
            ))}
          </div>
          <button
            className={toolbarButton}
            aria-label={t("terminal.new")}
            title={t("terminal.new")}
            disabled={tabs.length >= 4}
            onClick={add}
          >
            <Plus />
          </button>
          <span
            className="mr-2 ml-auto text-xs whitespace-nowrap text-secondary narrow:mr-px narrow:text-[11px]"
            title={t("terminal.permissions")}
          >
            {t("terminal.local")}
          </span>
          <button
            className={toolbarButton}
            aria-label={t("terminal.close")}
            title={t("terminal.close")}
            onClick={close}
          >
            <Trash2 />
          </button>
          <button
            className={toolbarButton}
            aria-label={t(maximized ? "terminal.restore" : "terminal.maximize")}
            title={t(maximized ? "terminal.restore" : "terminal.maximize")}
            onClick={() => setMaximized(!maximized)}
          >
            {maximized ? <Minimize2 /> : <Maximize2 />}
          </button>
          <button
            className={toolbarButton}
            aria-label={t("terminal.hide")}
            title={t("terminal.hide")}
            onClick={hide}
          >
            <ChevronDown />
          </button>
        </div>
        <Suspense
          fallback={
            <p role="status" className="mt-2.5 text-center text-xs/4.5 text-secondary">
              {t("terminal.starting")}
            </p>
          }
        >
          {tabs.map((id) => (
            <TerminalPane key={id} active={id === active && visible} expanded={maximized} />
          ))}
        </Suspense>
      </section>
    ),
  };
}
