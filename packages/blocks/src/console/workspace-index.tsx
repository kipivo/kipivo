import {
  workspaceListEmpty,
  workspaceListFailed,
  workspaceListLoading,
  workspacesTitle,
} from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Avatar } from "@kipivo/ui";
import { ArrowRight01Icon, Icon } from "@kipivo/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { consolePaths } from "../console-paths";
import { Notice } from "../notice";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { Title } from "./presentation";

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
        <Notice>{workspaceListLoading({}, { locale })}</Notice>
      ) : workspaces.isError ? (
        <Notice retry={() => void workspaces.refetch()}>
          {workspaceListFailed({}, { locale })}
        </Notice>
      ) : workspaces.data.length ? (
        <ul className="grid max-w-4xl gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {workspaces.data.map((workspace) => (
            <li
              key={workspace.id}
              className="group relative flex min-h-20 items-center gap-3.5 rounded-panel border border-border bg-card px-4 py-3.5 transition-colors duration-150 focus-within:ring-2 focus-within:ring-ring hover:border-input hover:bg-muted/40"
            >
              <Avatar
                aria-hidden
                className="size-10 rounded-control text-sm"
                fallback={Array.from(workspace.name)[0]?.toUpperCase() ?? "W"}
              />
              <Link
                className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground after:absolute after:inset-0 focus-visible:outline-none"
                href={consolePaths.workspace(workspace.id)}
              >
                {workspace.name}
              </Link>
              <Icon
                icon={ArrowRight01Icon}
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
              />
            </li>
          ))}
        </ul>
      ) : (
        <Notice>{workspaceListEmpty({}, { locale })}</Notice>
      )}
    </section>
  );
}
