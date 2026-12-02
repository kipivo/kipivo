import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { consoleOnline, consolePending, workspacesTitle } from "@kipivo/i18n/messages";
import type { MouseEvent, ReactNode } from "react";
import { consolePaths } from "../console-paths";
import { AccountMenu } from "./account-menu";
import { useConsole } from "./context";
import { Inbox } from "./inbox";
import { BrandMark, SidebarIcon } from "./sidebar-icon";
import { WorkspaceSwitcher } from "./workspace-switcher";

export type SidebarData = {
  workspaceId?: string;
  workspaces: readonly { id: string; name: string }[];
  pending: number;
  online: number;
};

type SidebarProps = SidebarData & {
  compact?: boolean;
  command?: ReactNode;
  control: ReactNode;
  close?: () => void;
};

type Destination = {
  icon:
    | "workspaces"
    | "bots"
    | "activity"
    | "routines"
    | "projects"
    | "files"
    | "runners"
    | "plugins"
    | "integrations"
    | "settings";
  label: string;
  href: string;
  exact?: boolean;
  count?: number;
  description?: string;
};

export function WorkspaceSidebar({
  workspaceId,
  workspaces,
  pending,
  online,
  compact = false,
  command,
  control,
  close,
}: SidebarProps) {
  const {
    navigation: { Link },
  } = useConsole();
  const { t } = useLocale();

  const hub: Destination[] = [
    {
      icon: "workspaces",
      label: t(workspacesTitle),
      href: consolePaths.home,
      exact: true,
    },
  ];
  const core: Destination[] = workspaceId
    ? [
        { icon: "bots", label: t(m.botTitle), href: consolePaths.bots(workspaceId) },
        {
          icon: "activity",
          label: t(m.activityTitle),
          href: consolePaths.activity(workspaceId),
          count: pending || undefined,
          description: pending ? t(consolePending, { count: pending }) : undefined,
        },
        {
          icon: "routines",
          label: t(m.routinesTitle),
          href: consolePaths.routines(workspaceId),
        },
        {
          icon: "projects",
          label: t(m.workspaceProjects),
          href: consolePaths.workspace(workspaceId),
          exact: true,
        },
      ]
    : [];
  const extensions: Destination[] = workspaceId
    ? [
        {
          icon: "files",
          label: t(m.fileLibraryTitle),
          href: consolePaths.files(workspaceId),
        },
        {
          icon: "runners",
          label: t(m.workspaceRunners),
          href: consolePaths.runners(workspaceId),
          count: online || undefined,
          description: t(consoleOnline, { count: online }),
        },
        {
          icon: "plugins",
          label: t(m.pluginsTitle),
          href: consolePaths.plugins(workspaceId),
        },
        {
          icon: "integrations",
          label: t(m.mcpTitle),
          href: consolePaths.integrations(workspaceId),
        },
      ]
    : [];
  const settings: Destination | undefined = workspaceId
    ? {
        icon: "settings",
        label: t(m.settingsTitle),
        href: consolePaths.settings(workspaceId),
      }
    : undefined;
  const onNavigate = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) close?.();
  };

  function link({ icon, label, href, exact, count, description }: Destination) {
    return (
      <Link
        key={icon}
        href={href}
        exact={exact}
        onClick={onNavigate}
        aria-label={label}
        aria-description={description}
        title={compact ? [label, description].filter(Boolean).join(" · ") : undefined}
        className={`relative flex h-9 shrink-0 items-center gap-2.5 rounded-control text-sm font-medium text-sidebar-foreground transition-colors duration-150 hover:bg-sidebar-accent/80 aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold aria-[current=page]:text-sidebar-primary focus-visible:outline-2 focus-visible:outline-sidebar-ring ${compact ? "justify-center px-0" : "px-2.5"}`}
      >
        <SidebarIcon name={icon} />
        <span className={compact ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>
        {count !== undefined && (
          <span
            aria-hidden
            className={`inline-flex items-center gap-1 rounded-full text-[11px] font-medium tabular-nums ${
              icon === "runners"
                ? "text-success"
                : "bg-warning-soft px-1.5 py-0.5 leading-none text-warning"
            } ${compact ? "absolute top-0.5 right-0.5 px-1 text-[9px]" : ""}`}
          >
            {icon === "runners" && (
              <span className="size-1.5 rounded-full bg-current motion-safe:animate-status-pulse" />
            )}
            {count}
          </span>
        )}
      </Link>
    );
  }

  return (
    <nav
      aria-label={t(m.consoleWorkspace)}
      className={`flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground select-none ${compact ? "px-2 py-3" : "px-3.5 py-3"}`}
    >
      <div className={compact ? "grid place-items-center gap-2" : "grid gap-2.5"}>
        <div
          className={`flex items-center ${compact ? "flex-col gap-2" : "justify-between gap-2 px-0.5"}`}
        >
          <Link
            href={workspaceId ? consolePaths.workspace(workspaceId) : consolePaths.home}
            aria-label="Kipivo"
            onClick={onNavigate}
            className="flex items-center gap-2 rounded-control py-0.5 text-sm font-semibold tracking-tight text-sidebar-foreground hover:opacity-85"
          >
            <BrandMark className="size-5" />
            {!compact && <span>Kipivo</span>}
          </Link>
          {control}
        </div>

        <WorkspaceSwitcher
          workspaceId={workspaceId}
          workspaces={workspaces}
          compact={compact}
          close={close}
        />

        {workspaceId && (
          <div
            className={compact ? "grid place-items-center gap-1.5" : "flex items-center gap-1.5"}
          >
            <div className={compact ? undefined : "min-w-0 flex-1"}>{command}</div>
            {!close && (
              <Inbox workspaceId={workspaceId} compact surface="panel" placement="sidebar" />
            )}
          </div>
        )}
      </div>

      <div className="mt-4 grid min-h-0 flex-1 auto-rows-max gap-3 overflow-y-auto overscroll-contain py-0.5">
        {workspaceId ? (
          <>
            <div className="grid gap-1">{core.map(link)}</div>
            <div className="grid gap-1 border-t border-sidebar-border pt-3">
              {extensions.map(link)}
            </div>
          </>
        ) : (
          <div className="grid gap-1">{hub.map(link)}</div>
        )}
      </div>

      <div className="mt-3 grid shrink-0 gap-2 border-t border-sidebar-border pt-3">
        {settings && link(settings)}
        <AccountMenu compact={compact} />
      </div>
    </nav>
  );
}
