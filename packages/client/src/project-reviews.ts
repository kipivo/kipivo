import { useQueries, useQuery } from "@tanstack/react-query";
import type { KipivoClient } from "./react";

export function useProjectReviews(client: KipivoClient, workspaceId: string) {
  const projects = useQuery(client.queries.projects(workspaceId));
  const tasks = useQueries({
    queries: (projects.data ?? []).map((project) => client.queries.tasks(workspaceId, project.id)),
  });
  const open = tasks.flatMap(({ data }) => data?.filter(({ status }) => status === "open") ?? []);
  const runs = useQueries({
    queries: open.map((task) => client.queries.runs(workspaceId, task.id)),
  });
  const names = new Map(projects.data?.map((project) => [project.id, project.name]));
  const reviews = runs.flatMap(({ data }, index) => {
    const task = open[index];
    if (!task || !data) return [];
    return data
      .filter(({ status }) => status === "awaiting_review")
      .map((run) => ({ run, task, projectName: names.get(task.projectId) }));
  });
  const queries = [projects, ...tasks, ...runs];
  return {
    projects: projects.data ?? [],
    reviews: reviews.sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt)),
    pending: queries.some(({ isPending }) => isPending),
    error: queries.some(({ isError }) => isError),
    refreshing: queries.some(({ isRefetching }) => isRefetching),
    refresh: () => Promise.all(queries.map((query) => query.refetch())),
  };
}
