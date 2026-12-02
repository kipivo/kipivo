import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button } from "@kipivo/ui";
import { useEffect, useId, useRef, type RefObject } from "react";
import { useConsoleUi } from "../store/console-ui";
import { Inbox } from "./inbox";
import { WorkspaceSidebar, type SidebarData } from "./sidebar";
import { BrandMark, SidebarIcon } from "./sidebar-icon";

export function CommandTrigger({
  small,
  onOpen,
}: {
  small: boolean;
  onOpen?: (trigger: HTMLButtonElement) => void;
}) {
  const { t } = useLocale();
  const openPalette = useConsoleUi((state) => state.openCommandPalette);
  const commandLabel = t(m.paletteTitle);
  return (
    <Button
      size="sm"
      variant="secondary"
      className={
        small
          ? "size-8 shrink-0 px-0 text-muted-foreground shadow-xs hover:text-foreground"
          : "w-full justify-start gap-2 bg-card px-2.5 font-normal text-muted-foreground shadow-xs hover:text-foreground"
      }
      aria-label={commandLabel}
      title={small ? commandLabel : undefined}
      aria-keyshortcuts="Meta+K Control+K"
      onClick={(event) => {
        if (onOpen) onOpen(event.currentTarget);
        else openPalette(event.currentTarget);
      }}
    >
      <SidebarIcon name="search" />
      {!small && (
        <>
          <span className="min-w-0 flex-1 truncate text-left text-xs">{commandLabel}</span>
          <kbd
            aria-hidden
            className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px] leading-none font-medium text-muted-foreground"
          >
            ⌘K
          </kbd>
        </>
      )}
    </Button>
  );
}

export function MobileNav({
  sidebar,
  resizeFocus,
}: {
  sidebar: SidebarData;
  resizeFocus: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useLocale();
  const drawerOpen = useConsoleUi((state) => state.drawerOpen);
  const setDrawerOpen = useConsoleUi((state) => state.setDrawerOpen);
  const openPalette = useConsoleUi((state) => state.openCommandPalette);
  const drawer = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const drawerId = useId();
  const drawerTitleId = useId();

  useEffect(() => {
    const dialog = drawer.current;
    const menuButton = menu.current;
    const resizeTarget = resizeFocus.current;
    if (!drawerOpen || !dialog) return;
    const wide = window.matchMedia("(min-width: 64rem)");
    if (wide.matches) {
      setDrawerOpen(false);
      return;
    }
    dialog.showModal();
    dismiss.current?.focus();
    const onResize = () => {
      if (wide.matches) setDrawerOpen(false);
    };
    wide.addEventListener("change", onResize);
    return () => {
      wide.removeEventListener("change", onResize);
      if (dialog.open) dialog.close();
      (wide.matches ? (resizeTarget ?? document.getElementById("main")) : menuButton)?.focus({
        preventScroll: true,
      });
    };
  }, [drawerOpen, resizeFocus, setDrawerOpen]);

  function closeDrawer() {
    drawer.current?.close();
    setDrawerOpen(false);
  }

  const menuLabel = t(m.consoleOpenNavigation);
  const closeLabel = t(m.consoleCloseNavigation);

  return (
    <>
      <header className="sticky top-(--console-top-inset) z-10 flex shrink-0 items-center gap-2.5 border-b border-sidebar-border bg-sidebar px-4 py-2.5 lg:hidden">
        <Button
          ref={menu}
          size="sm"
          variant="ghost"
          className="size-8 px-0 text-muted-foreground hover:text-foreground"
          aria-label={menuLabel}
          aria-haspopup="dialog"
          aria-expanded={drawerOpen}
          aria-controls={drawerId}
          onClick={() => setDrawerOpen(true)}
        >
          <SidebarIcon name="menu" />
        </Button>
        <span className="flex flex-1 items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
          <BrandMark className="size-5" />
          <span>Kipivo</span>
        </span>
        {sidebar.workspaceId && (
          <Inbox workspaceId={sidebar.workspaceId} compact surface="panel" placement="topbar" />
        )}
        {sidebar.workspaceId && <CommandTrigger small />}
      </header>
      <dialog
        ref={drawer}
        id={drawerId}
        aria-labelledby={drawerTitleId}
        className="fixed top-(--console-top-inset) right-auto bottom-0 left-0 m-0 h-[calc(100dvh-var(--console-top-inset))] max-h-none w-[min(19rem,calc(100vw-2rem))] max-w-none overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-float backdrop:bg-black/45"
        onCancel={(event) => {
          event.preventDefault();
          closeDrawer();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeDrawer();
        }}
      >
        <h2 id={drawerTitleId} className="sr-only">
          {t(m.consoleWorkspace)}
        </h2>
        {drawerOpen && (
          <WorkspaceSidebar
            {...sidebar}
            command={
              sidebar.workspaceId ? (
                <CommandTrigger
                  small={false}
                  onOpen={() => {
                    const trigger = menu.current;
                    closeDrawer();
                    openPalette(trigger);
                  }}
                />
              ) : null
            }
            close={closeDrawer}
            control={
              <Button
                ref={dismiss}
                size="sm"
                variant="ghost"
                className="size-8 shrink-0 px-0 text-muted-foreground hover:text-foreground"
                aria-label={closeLabel}
                title={closeLabel}
                onClick={closeDrawer}
              >
                <SidebarIcon name="close" />
              </Button>
            }
          />
        )}
      </dialog>
    </>
  );
}
