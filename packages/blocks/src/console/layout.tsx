import { useRealtime } from "@kipivo/client/react";
import { workspacesTitle } from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useHost } from "../host";
import { Notice } from "../notice";
import { useMessages } from "../shared";
import { consolePaths } from "../console-paths";
import { WorkspaceCommand } from "../workspace-command";
import { useWorkspaceApprovalActions } from "./approval-actions";
import { useConsoleAppearance } from "./appearance";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { Inbox } from "./inbox";
import { Title } from "./presentation";
import { WorkspaceSidebar } from "./sidebar";
import { BrandMark, SidebarIcon } from "./sidebar-icon";
import { useConsolePrefs } from "../store/console-prefs";

function WorkspaceLive({
  workspaceId,
  approvals,
}: {
  workspaceId: string;
  approvals?: RpcOutput["bots"]["activity"]["approvals"];
}) {
  const { client, onForeground } = useConsole();
  useRealtime(client, { workspaceId, onForeground });
  useWorkspaceApprovalActions(workspaceId, approvals);
  return null;
}

export function ConsoleLayout({
  workspaceId,
  initialWorkspaces,
  children,
}: {
  workspaceId?: string;
  initialWorkspaces?: RpcOutput["workspaces"]["list"];
  children: ReactNode;
}) {
  useConsoleAppearance();
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const { sidebarTopInset = 0 } = useHost();
  const { t } = useMessages();
  const compact = useConsolePrefs((state) => state.sidebarCompact);
  const toggleCompact = useConsolePrefs((state) => state.toggleSidebarCompact);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (!useConsolePrefs.persist.hasHydrated()) void useConsolePrefs.persist.rehydrate();
  }, []);

  const commandOpen = useRef<((returnTo: HTMLElement) => void) | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const resizeFocus = useRef<HTMLButtonElement>(null);
  const railId = useId();
  const drawerId = useId();
  const drawerTitleId = useId();
  const workspaces = useQuery({
    ...client.queries.workspaces(),
    initialData: initialWorkspaces,
    initialDataUpdatedAt: initialWorkspaces ? 0 : undefined,
  });
  const activity = useQuery({
    ...client.queries.botActivity(workspaceId ?? ""),
    enabled: Boolean(workspaceId),
  });
  const runners = useQuery({
    ...client.queries.runners(workspaceId ?? ""),
    enabled: Boolean(workspaceId),
  });
  const sidebar = {
    workspaceId,
    workspaces: workspaces.data ?? [],
    pending: workspaceId ? (activity.data?.approvals.length ?? 0) : 0,
    online: workspaceId ? (runners.data?.filter(({ online }) => online).length ?? 0) : 0,
  };

  useEffect(() => {
    const dialog = drawer.current;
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
      (wide.matches ? resizeFocus : menu).current?.focus({ preventScroll: true });
    };
  }, [drawerOpen]);

  function closeDrawer() {
    drawer.current?.close();
    setDrawerOpen(false);
  }

  const collapseLabel = t(compact ? "console.expandSidebar" : "console.collapseSidebar");
  const commandLabel = t("palette.title");
  const menuLabel = t("console.openNavigation");
  const closeLabel = t("console.closeNavigation");
  const command = (small: boolean) =>
    workspaceId ? (
      <Button
        size="sm"
        variant="secondary"
        className={
          small
            ? "size-8 shrink-0 px-0 text-muted-foreground shadow-xs hover:text-ink"
            : "w-full justify-start gap-2 bg-panel px-2.5 font-normal text-muted-foreground shadow-xs hover:text-ink"
        }
        aria-label={commandLabel}
        title={small ? commandLabel : undefined}
        aria-keyshortcuts="Meta+K Control+K"
        onClick={(event) => {
          if (drawer.current?.contains(event.currentTarget) && menu.current) {
            const trigger = menu.current;
            closeDrawer();
            commandOpen.current?.(trigger);
          } else commandOpen.current?.(event.currentTarget);
        }}
      >
        <SidebarIcon name="search" />
        {!small && (
          <>
            <span className="min-w-0 flex-1 truncate text-left text-xs">{commandLabel}</span>
            <kbd
              aria-hidden
              className="rounded border border-line bg-raised px-1 py-0.5 font-mono text-[10px] leading-none font-medium text-muted-foreground"
            >
              ⌘K
            </kbd>
          </>
        )}
      </Button>
    ) : null;

  return (
    <div
      className="min-h-[calc(100dvh-var(--console-top-inset))] min-w-0 bg-rail lg:grid lg:grid-cols-[auto_minmax(0,1fr)]"
      style={{ "--console-top-inset": `${sidebarTopInset}px` } as CSSProperties}
    >
      <aside
        id={railId}
        className={`sticky top-(--console-top-inset) hidden h-[calc(100dvh-var(--console-top-inset))] self-start bg-rail motion-safe:transition-[width] motion-safe:duration-150 motion-safe:ease-out lg:block ${compact ? "w-14" : "w-60"}`}
      >
        <WorkspaceSidebar
          {...sidebar}
          compact={compact}
          command={command(compact)}
          control={
            <Button
              ref={resizeFocus}
              size="sm"
              variant="ghost"
              className="size-8 shrink-0 px-0 text-muted-foreground hover:bg-panel/70 hover:text-ink"
              aria-expanded={!compact}
              aria-controls={railId}
              aria-label={collapseLabel}
              title={collapseLabel}
              onClick={toggleCompact}
            >
              <SidebarIcon name={compact ? "expand" : "collapse"} />
            </Button>
          }
        />
      </aside>
      <header className="sticky top-(--console-top-inset) z-10 flex items-center gap-2.5 border-b border-line bg-rail/90 px-4 py-2 backdrop-blur-md lg:hidden">
        <Button
          ref={menu}
          size="sm"
          variant="ghost"
          className="size-8 px-0 text-muted-foreground hover:text-ink"
          aria-label={menuLabel}
          aria-haspopup="dialog"
          aria-expanded={drawerOpen}
          aria-controls={drawerId}
          onClick={() => setDrawerOpen(true)}
        >
          <SidebarIcon name="menu" />
        </Button>
        <span className="flex flex-1 items-center gap-2 text-sm font-semibold tracking-tight text-ink">
          <BrandMark className="size-5" />
          <span>Kipivo</span>
        </span>
        {workspaceId && <Inbox workspaceId={workspaceId} compact surface="panel" />}
        {command(true)}
      </header>
      <dialog
        ref={drawer}
        id={drawerId}
        aria-labelledby={drawerTitleId}
        className="fixed top-(--console-top-inset) right-auto bottom-0 left-0 m-0 h-[calc(100dvh-var(--console-top-inset))] max-h-none w-[min(18rem,calc(100vw-3rem))] max-w-none overflow-hidden border-r border-line bg-rail text-ink shadow-float backdrop:bg-black/45"
        onCancel={(event) => {
          event.preventDefault();
          closeDrawer();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeDrawer();
        }}
      >
        <h2 id={drawerTitleId} className="sr-only">
          {t("console.workspace")}
        </h2>
        {drawerOpen && (
          <WorkspaceSidebar
            {...sidebar}
            command={command(false)}
            close={closeDrawer}
            control={
              <Button
                ref={dismiss}
                size="sm"
                variant="ghost"
                className="size-8 shrink-0 px-0 text-muted-foreground hover:text-ink"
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
      <main
        id="main"
        tabIndex={-1}
        className="min-w-0 bg-panel lg:my-2 lg:mr-2 lg:min-h-[calc(100dvh-var(--console-top-inset)-1rem)] lg:rounded-panel lg:border lg:border-line lg:shadow-card"
      >
        <div className="mx-auto w-full min-w-0 max-w-[96rem] px-4 py-6 sm:px-7 sm:py-7">
          {children}
        </div>
      </main>
      {workspaceId && (
        <>
          <WorkspaceLive workspaceId={workspaceId} approvals={activity.data?.approvals} />
          <WorkspaceCommand
            key={workspaceId}
            client={client}
            workspaceId={workspaceId}
            navigate={navigate}
            openRef={commandOpen}
            dispatch={(onDispatched) => (
              <Dispatch workspaceId={workspaceId} onDispatched={onDispatched} />
            )}
          />
        </>
      )}
    </div>
  );
}

export function ConsoleHubLayout({ children }: { children: ReactNode }) {
  return <ConsoleLayout>{children}</ConsoleLayout>;
}

export function WorkspaceShell({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  return <ConsoleLayout workspaceId={workspaceId}>{children}</ConsoleLayout>;
}

export function WorkspaceIndex({
  initialWorkspaces,
}: {
  initialWorkspaces?: RpcOutput["workspaces"]["list"];
}) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { locale } = useMessages();
  const workspaces = useQuery({
    ...client.queries.workspaces(),
    initialData: initialWorkspaces,
    initialDataUpdatedAt: initialWorkspaces ? 0 : undefined,
  });
  return (
    <section className="grid gap-5">
      <Title>{workspacesTitle({}, { locale })}</Title>
      {workspaces.isPending ? (
        <Notice>Loading workspaces…</Notice>
      ) : workspaces.isError ? (
        <Notice retry={() => void workspaces.refetch()}>Could not load workspaces.</Notice>
      ) : workspaces.data.length ? (
        <ul className="grid max-w-4xl gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {workspaces.data.map((workspace) => (
            <li
              key={workspace.id}
              className="group relative flex items-center gap-3.5 rounded-panel border border-line bg-panel px-4 py-3.5 shadow-xs transition-[border-color,box-shadow,background-color] duration-150 focus-within:ring-2 focus-within:ring-ring hover:border-line-strong hover:bg-raised/40 hover:shadow-card"
            >
              <span
                aria-hidden
                className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-line bg-raised text-sm font-semibold text-ink"
              >
                {Array.from(workspace.name)[0]?.toUpperCase() ?? "W"}
              </span>
              <Link
                className="min-w-0 flex-1 truncate text-sm font-semibold text-ink after:absolute after:inset-0 focus-visible:outline-none"
                href={consolePaths.workspace(workspace.id)}
              >
                {workspace.name}
              </Link>
              <svg
                aria-hidden
                viewBox="0 0 16 16"
                fill="none"
                className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink"
              >
                <path
                  d="m6 4 4 4-4 4"
                  stroke="currentColor"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </li>
          ))}
        </ul>
      ) : (
        <Notice>No workspaces are available for this account.</Notice>
      )}
    </section>
  );
}
