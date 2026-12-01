import { consoleOnline, consolePending } from "@kipivo/i18n/messages";
import { Button } from "@kipivo/ui";
import { useState, type MouseEvent, type ReactNode } from "react";
import { useHost } from "../host";
import { useMessages } from "../shared";
import { consolePaths } from "../console-paths";
import { saveTheme, useAppearanceTheme } from "./appearance";
import { useConsole } from "./context";
import { SidebarIcon } from "./sidebar-icon";
import { CreateWorkspace } from "./workspace-create";
import { Inbox } from "./inbox";

export function SignOutButton({ compact = false }: { compact?: boolean }) {
  const { signOut } = useHost();
  const { t } = useMessages();
  const [action, setAction] = useState<"idle" | "pending" | "error">("idle");
  if (!signOut) return null;
  const label = t("console.signOut");
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={action === "pending"}
        aria-label={label}
        title={compact ? label : undefined}
        onClick={() => {
          setAction("pending");
          void Promise.resolve()
            .then(signOut)
            .then(
              () => setAction("idle"),
              () => setAction("error"),
            );
        }}
      >
        <SidebarIcon name="logout" />
        <span className={compact ? "sr-only" : undefined}>{label}</span>
      </Button>
      {action === "error" && (
        <p role="alert" className="px-1 text-xs wrap-anywhere text-danger">
          {t("console.signOutFailed")}
        </p>
      )}
    </>
  );
}

function ThemeShortcut({ compact }: { compact: boolean }) {
  const { t } = useMessages();
  const theme = useAppearanceTheme();
  const label = t("appearance");
  const action = t("console.changeAppearance");
  return (
    <div
      title={compact ? action : undefined}
      className={`relative inline-flex min-h-8 cursor-pointer items-center rounded-control text-sm font-medium hover:bg-raised focus-within:ring-2 focus-within:ring-primary ${compact ? "w-8 justify-center" : "gap-2 px-2"}`}
    >
      <SidebarIcon name="theme" />
      <span className={compact ? "sr-only" : undefined}>{label}</span>
      <select
        aria-label={action}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        value={theme}
        onChange={(event) => {
          const { value } = event.currentTarget;
          if (value === "system" || value === "dark" || value === "light") saveTheme(value);
        }}
      >
        {(["system", "light", "dark"] as const).map((value) => (
          <option key={value} value={value}>
            {t(`appearance.${value}`)}
          </option>
        ))}
      </select>
    </div>
  );
}

type SidebarProps = {
  workspaceId: string;
  workspaces: readonly { id: string; name: string }[];
  pending: number;
  online: number;
  compact?: boolean;
  command: ReactNode;
  control: ReactNode;
  close?: () => void;
};

type Destination = {
  icon: "bots" | "activity" | "projects" | "files" | "runners" | "integrations" | "settings";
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
  const { account } = useHost();
  const {
    navigation: { Link, navigate },
  } = useConsole();
  const { locale, t } = useMessages();
  const [switchError, setSwitchError] = useState(false);
  const currentName =
    workspaces.find(({ id }) => id === workspaceId)?.name ?? t("console.workspace");
  const name = account?.name || account?.email || t("console.account");
  const core: Destination[] = [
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
  ];
  const extensions: Destination[] = [
    { icon: "files", label: t("files.title"), href: consolePaths.files(workspaceId) },
    {
      icon: "runners",
      label: t("workspace.runners"),
      href: consolePaths.runners(workspaceId),
      count: online || undefined,
      description: consoleOnline({ count: online }, { locale }),
    },
    { icon: "integrations", label: t("mcp.title"), href: consolePaths.integrations(workspaceId) },
  ];
  const settings: Destination = {
    icon: "settings",
    label: t("settings.title"),
    href: consolePaths.settings(workspaceId),
  };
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
        className={`relative flex min-h-9 shrink-0 items-center gap-2.5 rounded-control text-sm font-medium text-muted-foreground hover:bg-raised hover:text-ink aria-[current=page]:bg-raised aria-[current=page]:font-semibold aria-[current=page]:text-ink ${compact ? "justify-center" : "px-2.5"}`}
      >
        <SidebarIcon name={icon} />
        <span className={compact ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>
        {count !== undefined && (
          <span
            aria-hidden
            className={`inline-flex items-center gap-1 rounded-full px-1 text-[11px] tabular-nums ${icon === "runners" ? "text-positive" : "bg-accent-soft text-info"} ${compact ? "absolute top-0 right-0.5 px-0.5 text-[9px]" : ""}`}
          >
            {icon === "runners" && <span className="size-1.5 rounded-full bg-current" />}
            {count}
          </span>
        )}
      </Link>
    );
  }

  return (
    <nav
      aria-label={t("console.workspace")}
      className={`flex h-full min-h-0 flex-col bg-canvas ${compact ? "px-2 py-3" : "px-3 py-4"}`}
    >
      <div className={compact ? "grid place-items-center gap-2" : "grid gap-3"}>
        <div
          className={`flex items-center ${compact ? "flex-col gap-2" : "justify-between gap-2 px-1"}`}
        >
          <Link
            href={consolePaths.home}
            aria-label="Kipivo"
            onClick={onNavigate}
            className="font-mono text-base font-semibold tracking-tight text-ink"
          >
            {compact ? "K" : "Kipivo"}
          </Link>
          {control}
        </div>
        {workspaces.length > 1 ? (
          <select
            aria-label={t("console.workspace")}
            title={currentName}
            className="w-full min-w-0 rounded-control border border-line bg-panel p-1.5 text-sm text-ink"
            value={workspaceId}
            onChange={(event) => {
              setSwitchError(false);
              void navigate(consolePaths.workspace(event.currentTarget.value)).then(
                () => close?.(),
                () => setSwitchError(true),
              );
            }}
          >
            {workspaces.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <div
            title={currentName}
            className={`w-full truncate rounded-control bg-raised text-xs font-medium text-muted-foreground ${compact ? "px-1.5 py-2 text-center" : "px-2.5 py-2"}`}
          >
            {compact ? (
              <>
                <span aria-hidden>{Array.from(currentName)[0]}</span>
                <span className="sr-only">{currentName}</span>
              </>
            ) : (
              currentName
            )}
          </div>
        )}
        {switchError && (
          <p role="alert" className="text-xs text-danger">
            {t("palette.navigationFailed")}
          </p>
        )}
        <CreateWorkspace compact={compact} close={close} />
        {command}
        {!close && <Inbox workspaceId={workspaceId} compact={compact} />}
      </div>
      <div className="mt-4 grid min-h-0 flex-1 auto-rows-max gap-3 overflow-y-auto overscroll-contain">
        <div className="grid gap-0.5">{core.map(link)}</div>
        <div className="grid gap-0.5 border-t border-line pt-3">{extensions.map(link)}</div>
      </div>
      <div className="mt-3 grid shrink-0 gap-2 border-t border-line pt-3">
        {link(settings)}
        <div
          title={compact ? name : undefined}
          className={`flex min-w-0 items-center gap-2 ${compact ? "justify-center" : "px-2"}`}
        >
          <span
            aria-hidden
            className="grid size-7 shrink-0 place-items-center rounded-control bg-accent-soft text-xs font-semibold text-primary"
          >
            {account ? Array.from(name)[0]?.toUpperCase() : <SidebarIcon name="account" />}
          </span>
          <div className={compact ? "sr-only" : "min-w-0"}>
            <p className="truncate text-xs font-semibold text-ink">{name}</p>
            {account?.email && account.email !== name && (
              <p className="truncate text-xs text-muted-foreground">{account.email}</p>
            )}
          </div>
        </div>
        <div className={`flex flex-wrap ${compact ? "justify-center" : "gap-1"}`}>
          <ThemeShortcut compact={compact} />
          <SignOutButton compact={compact} />
        </div>
      </div>
    </nav>
  );
}
