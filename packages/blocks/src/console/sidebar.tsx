import { consoleOnline, consolePending, workspacesTitle } from "@kipivo/i18n/messages";
import { Select } from "@kipivo/ui";
import { useState, type MouseEvent, type ReactNode } from "react";
import { useMessages } from "../shared";
import { consolePaths } from "../console-paths";
import { AccountMenu } from "./account-menu";
import { useConsole } from "./context";
import { BrandMark, SidebarIcon } from "./sidebar-icon";
import { CreateWorkspace } from "./workspace-create";
import { Inbox } from "./inbox";

type SidebarProps = {
  workspaceId?: string;
  workspaces: readonly { id: string; name: string }[];
  pending: number;
  online: number;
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
    | "projects"
    | "files"
    | "runners"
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
    navigation: { Link, navigate },
  } = useConsole();
  const { locale, t } = useMessages();
  const [switchError, setSwitchError] = useState(false);
  const currentName =
    (workspaceId ? workspaces.find(({ id }) => id === workspaceId)?.name : undefined) ??
    t("console.workspace");
  const workspaceInitial = Array.from(currentName)[0]?.toUpperCase() ?? "W";

  const hub: Destination[] = [
    {
      icon: "workspaces",
      label: workspacesTitle({}, { locale }),
      href: consolePaths.home,
      exact: true,
    },
  ];
  const core: Destination[] = workspaceId
    ? [
        { icon: "bots", label: t("bot.title"), href: consolePaths.bots(workspaceId) },
        {
          icon: "activity",
          label: t("activity.title"),
          href: consolePaths.activity(workspaceId),
          count: pending || undefined,
          description: pending ? consolePending({ count: pending }, { locale }) : undefined,
        },
        {
          icon: "projects",
          label: t("workspace.projects"),
          href: consolePaths.workspace(workspaceId),
          exact: true,
        },
      ]
    : [];
  const extensions: Destination[] = workspaceId
    ? [
        { icon: "files", label: t("files.title"), href: consolePaths.files(workspaceId) },
        {
          icon: "runners",
          label: t("workspace.runners"),
          href: consolePaths.runners(workspaceId),
          count: online || undefined,
          description: consoleOnline({ count: online }, { locale }),
        },
        {
          icon: "integrations",
          label: t("mcp.title"),
          href: consolePaths.integrations(workspaceId),
        },
      ]
    : [];
  const settings: Destination | undefined = workspaceId
    ? {
        icon: "settings",
        label: t("settings.title"),
        href: consolePaths.settings(workspaceId),
      }
    : undefined;
  const showWorkspaceSelect = workspaceId ? workspaces.length > 1 : workspaces.length > 0;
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
        className={`relative flex h-8.5 shrink-0 items-center gap-2.5 rounded-control text-[13.5px] font-medium text-muted-foreground transition-[background-color,color,box-shadow] duration-150 hover:bg-panel/70 hover:text-ink aria-[current=page]:bg-panel aria-[current=page]:font-semibold aria-[current=page]:text-ink aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-line ${compact ? "justify-center px-0" : "px-2.5"}`}
      >
        <SidebarIcon name={icon} />
        <span className={compact ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>
        {count !== undefined && (
          <span
            aria-hidden
            className={`inline-flex items-center gap-1 rounded-full text-[11px] font-medium tabular-nums ${
              icon === "runners"
                ? "text-positive"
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
      aria-label={t("console.workspace")}
      className={`flex h-full min-h-0 flex-col bg-rail select-none ${compact ? "px-2 py-3" : "px-3 py-3"}`}
    >
      <div className={compact ? "grid place-items-center gap-2" : "grid gap-2.5"}>
        <div
          className={`flex items-center ${compact ? "flex-col gap-2" : "justify-between gap-2 px-0.5"}`}
        >
          <Link
            href={consolePaths.home}
            aria-label="Kipivo"
            onClick={onNavigate}
            className="flex items-center gap-2 rounded-control py-0.5 text-sm font-semibold tracking-tight text-ink hover:opacity-85"
          >
            <BrandMark className="size-5" />
            {!compact && <span>Kipivo</span>}
          </Link>
          {control}
        </div>

        <div className={compact ? "grid place-items-center gap-1.5" : "flex items-center gap-1.5"}>
          {showWorkspaceSelect ? (
            <div className={compact ? "w-9" : "min-w-0 flex-1"}>
              <Select
                aria-label={t("console.workspace")}
                title={currentName}
                placeholder={t("console.workspace")}
                size="sm"
                className={
                  compact
                    ? "max-w-9 gap-0 bg-panel px-1.5 shadow-xs"
                    : "bg-panel font-medium shadow-xs"
                }
                value={workspaceId ?? null}
                items={workspaces.map(({ id, name }) => ({ value: id, label: name }))}
                onValueChange={(id) => {
                  setSwitchError(false);
                  void navigate(consolePaths.workspace(id)).then(
                    () => close?.(),
                    () => setSwitchError(true),
                  );
                }}
              />
            </div>
          ) : (
            <div
              title={currentName}
              className={`flex h-8 min-w-0 items-center gap-2 rounded-control border border-line bg-panel text-xs font-medium text-ink shadow-xs ${compact ? "w-9 justify-center px-0" : "flex-1 px-2"}`}
            >
              <span
                aria-hidden
                className="grid size-4.5 shrink-0 place-items-center rounded-[5px] bg-raised text-[10px] font-semibold text-muted-foreground"
              >
                {workspaceInitial}
              </span>
              {compact ? (
                <span className="sr-only">{currentName}</span>
              ) : (
                <span className="truncate">{currentName}</span>
              )}
            </div>
          )}
          <CreateWorkspace compact={compact} iconOnly close={close} />
        </div>

        {switchError && (
          <p role="alert" className="text-xs text-danger">
            {t("palette.navigationFailed")}
          </p>
        )}

        {workspaceId && (
          <div
            className={compact ? "grid place-items-center gap-1.5" : "flex items-center gap-1.5"}
          >
            <div className={compact ? undefined : "min-w-0 flex-1"}>{command}</div>
            {!close && <Inbox workspaceId={workspaceId} compact surface="panel" />}
          </div>
        )}
      </div>

      <div className="mt-4 grid min-h-0 flex-1 auto-rows-max gap-3 overflow-y-auto overscroll-contain py-0.5">
        {workspaceId ? (
          <>
            <div className="grid gap-0.5">{core.map(link)}</div>
            <div className="grid gap-0.5 border-t border-line pt-3">{extensions.map(link)}</div>
          </>
        ) : (
          <div className="grid gap-0.5">{hub.map(link)}</div>
        )}
      </div>

      <div className="mt-3 grid shrink-0 gap-2 border-t border-line pt-3">
        {settings && link(settings)}
        <AccountMenu compact={compact} />
      </div>
    </nav>
  );
}
