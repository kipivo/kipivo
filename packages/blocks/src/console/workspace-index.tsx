import { workspacesTitle } from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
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
