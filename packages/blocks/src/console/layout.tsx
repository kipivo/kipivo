import { useRealtime } from "@kipivo/client/react";
import { consoleSignOut, consoleSignOutFailed, workspacesTitle } from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useHost } from "../host";
import { Notice } from "../notice";
import { useMessages } from "../shared";
import { consolePaths } from "../console-paths";
import { WorkspaceCommand } from "../workspace-command";
import { useConsoleAppearance } from "./appearance";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { row, Title } from "./presentation";

const nav =
  "rounded-control px-3 py-2 text-sm font-medium text-muted-foreground hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-primary";

export function ConsoleHeader() {
  useConsoleAppearance();
  const {
    navigation: { Link },
  } = useConsole();
  const { signOut } = useHost();
  const { locale } = useMessages();
  const [action, setAction] = useState<"idle" | "pending" | "error">("idle");
  return (
    <header className="border-b border-line bg-panel">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
        <Link
          href={consolePaths.home}
          className="font-mono text-lg font-semibold tracking-tight text-ink"
        >
          Kipivo
        </Link>
        <div className="flex items-center gap-3">
          {action === "error" && (
            <span role="alert" className="text-sm text-danger">
              {consoleSignOutFailed({}, { locale })}
            </span>
          )}
          {signOut && (
            <Button
              size="sm"
              variant="ghost"
              disabled={action === "pending"}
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
              {consoleSignOut({}, { locale })}
            </Button>
          )}
        </div>
      </div>
    </header>
  );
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
  const workspaces = useQuery({ ...client.queries.workspaces(), initialData: initialWorkspaces });
  return (
    <section className="grid gap-5">
      <Title>{workspacesTitle({}, { locale })}</Title>
      {workspaces.isPending ? (
        <Notice>Loading workspaces…</Notice>
      ) : workspaces.isError ? (
        <Notice retry={() => void workspaces.refetch()}>Could not load workspaces.</Notice>
      ) : workspaces.data.length ? (
        <ul className="grid max-w-2xl gap-2">
          {workspaces.data.map((workspace) => (
            <li key={workspace.id}>
              <Link className={row} href={consolePaths.workspace(workspace.id)}>
                {workspace.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Notice>No workspaces are available for this account.</Notice>
      )}
    </section>
  );
}

export function Workspace({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const {
    client,
    onForeground,
    navigation: { Link, navigate },
  } = useConsole();
  useRealtime(client, { workspaceId, onForeground });
  const { t } = useMessages();
  return (
    <>
      <nav aria-label="Workspace" className="mb-6 flex flex-wrap gap-1 border-b border-line pb-3">
        <Link href={consolePaths.workspace(workspaceId)} className={nav} exact>
          {t("workspace.projects")}
        </Link>
        <Link href={consolePaths.bots(workspaceId)} className={nav}>
          {t("bot.title")}
        </Link>
        <Link href={consolePaths.activity(workspaceId)} className={nav}>
          {t("activity.title")}
        </Link>
        <Link href={consolePaths.runners(workspaceId)} className={nav}>
          {t("workspace.runners")}
        </Link>
        <Link href={consolePaths.settings(workspaceId)} className={nav}>
          {t("settings.title")}
        </Link>
        <Link href={consolePaths.integrations(workspaceId)} className={nav}>
          {t("mcp.title")}
        </Link>
        <WorkspaceCommand
          key={workspaceId}
          client={client}
          workspaceId={workspaceId}
          navigate={navigate}
          dispatch={(onDispatched) => (
            <Dispatch workspaceId={workspaceId} onDispatched={onDispatched} />
          )}
        />
      </nav>
      {children}
    </>
  );
}
