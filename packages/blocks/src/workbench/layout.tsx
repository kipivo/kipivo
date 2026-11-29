import { useRealtime } from "@kipivo/client/react";
import { workbenchSignOut, workbenchSignOutFailed, workspacesTitle } from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useHost } from "../host";
import { Notice } from "../notice";
import { useMessages } from "../shared";
import { workbenchPaths } from "../workbench-paths";
import { WorkspaceCommand } from "../workspace-command";
import { useWorkbenchAppearance } from "./appearance";
import { useWorkbench } from "./context";
import { Dispatch } from "./dispatch";
import { row, Title } from "./presentation";

const nav =
  "rounded-control px-3 py-2 text-sm font-medium text-muted-foreground hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-primary";

export function WorkbenchHeader() {
  useWorkbenchAppearance();
  const {
    navigation: { Link },
  } = useWorkbench();
  const { signOut } = useHost();
  const { locale } = useMessages();
  const [action, setAction] = useState<"idle" | "pending" | "error">("idle");
  return (
    <header className="border-b border-line bg-panel">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
        <Link href="/" className="font-mono text-lg font-semibold tracking-tight text-ink">
          Kipivo
        </Link>
        <div className="flex items-center gap-3">
          {action === "error" && (
            <span role="alert" className="text-sm text-danger">
              {workbenchSignOutFailed({}, { locale })}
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
              {workbenchSignOut({}, { locale })}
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
  } = useWorkbench();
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
              <Link className={row} href={workbenchPaths.workspace(workspace.id)}>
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
  } = useWorkbench();
  useRealtime(client, { workspaceId, onForeground });
  const { t } = useMessages();
  return (
    <>
      <nav aria-label="Workspace" className="mb-6 flex flex-wrap gap-1 border-b border-line pb-3">
        <Link href={workbenchPaths.workspace(workspaceId)} className={nav} exact>
          {t("workspace.projects")}
        </Link>
        <Link href={workbenchPaths.bots(workspaceId)} className={nav}>
          {t("bot.title")}
        </Link>
        <Link href={workbenchPaths.activity(workspaceId)} className={nav}>
          {t("activity.title")}
        </Link>
        <Link href={workbenchPaths.runners(workspaceId)} className={nav}>
          {t("workspace.runners")}
        </Link>
        <Link href={workbenchPaths.settings(workspaceId)} className={nav}>
          {t("settings.title")}
        </Link>
        <Link href={workbenchPaths.integrations(workspaceId)} className={nav}>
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
