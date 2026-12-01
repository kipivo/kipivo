import { useRealtime } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, type CSSProperties, type ReactNode } from "react";
import { useHost } from "../host";
import { useMessages } from "../shared";
import { useConsolePrefs, useHydrateConsolePrefs } from "../store/console-prefs";
import { WorkspaceCommand } from "../workspace-command";
import { useWorkspaceApprovalActions } from "./approval-actions";
import { useConsoleAppearance } from "./appearance";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { CommandTrigger, MobileNav } from "./mobile-nav";
import { WorkspaceSidebar } from "./sidebar";
import { SidebarIcon } from "./sidebar-icon";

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
  useHydrateConsolePrefs();
  useConsoleAppearance();
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const { sidebarTopInset = 0 } = useHost();
  const { t } = useMessages();
  const compact = useConsolePrefs((state) => state.sidebarCompact);
  const toggleCompact = useConsolePrefs((state) => state.toggleSidebarCompact);
  const resizeFocus = useRef<HTMLButtonElement>(null);
  const railId = useId();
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
  const collapseLabel = t(compact ? "console.expandSidebar" : "console.collapseSidebar");

  return (
    <div
      className="min-h-[calc(100dvh-var(--console-top-inset))] min-w-0 bg-sidebar lg:grid lg:grid-cols-[auto_minmax(0,1fr)]"
      style={{ "--console-top-inset": `${sidebarTopInset}px` } as CSSProperties}
    >
      <aside
        id={railId}
        className={`sticky top-(--console-top-inset) hidden h-[calc(100dvh-var(--console-top-inset))] self-start bg-sidebar motion-safe:transition-[width] motion-safe:duration-150 motion-safe:ease-out lg:block ${compact ? "w-14" : "w-60"}`}
      >
        <WorkspaceSidebar
          {...sidebar}
          compact={compact}
          command={workspaceId ? <CommandTrigger small={compact} /> : null}
          control={
            <Button
              ref={resizeFocus}
              size="sm"
              variant="ghost"
              className="size-8 shrink-0 px-0 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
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
      <MobileNav sidebar={sidebar} resizeFocus={resizeFocus} />
      <main
        id="main"
        tabIndex={-1}
        className="min-w-0 bg-background lg:my-2 lg:mr-2 lg:min-h-[calc(100dvh-var(--console-top-inset)-1rem)] lg:rounded-panel lg:border lg:border-sidebar-border"
      >
        <div className="mx-auto w-full min-w-0 max-w-[96rem] px-4 py-6 sm:px-8 sm:py-8">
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
