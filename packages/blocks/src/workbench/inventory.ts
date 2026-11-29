import { useQueries, useQuery } from "@tanstack/react-query";
import { useWorkbench } from "./context";

export function useInventory(workspaceId: string) {
  const { client } = useWorkbench();
  const projects = useQuery(client.queries.projects(workspaceId));
  const runners = useQuery(client.queries.runners(workspaceId));
  const bindings = useQueries({
    queries: (projects.data ?? []).map((project) =>
      client.queries.bindings(workspaceId, project.id),
    ),
  });
  return {
    projects: projects.data ?? [],
    runners: runners.data ?? [],
    bindings: bindings.flatMap((query) => query.data ?? []),
    pending: projects.isPending || runners.isPending || bindings.some((query) => query.isPending),
    error: projects.isError || runners.isError || bindings.some((query) => query.isError),
    refresh: () => {
      void projects.refetch();
      void runners.refetch();
      for (const query of bindings) void query.refetch();
    },
  };
}
