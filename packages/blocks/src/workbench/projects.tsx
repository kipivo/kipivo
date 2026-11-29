import type { RpcOutput } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { Notice } from "../notice";
import { workbenchPaths } from "../workbench-paths";
import { useWorkbench } from "./context";
import { Dispatch } from "./dispatch";
import { row, Title } from "./presentation";

type Project = RpcOutput["projects"]["list"][number];

export function Projects({ workspaceId }: { workspaceId: string }) {
  const { client } = useWorkbench();
  const projects = useQuery(client.queries.projects(workspaceId));
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
      <section className="grid gap-4">
        <Title>Projects</Title>
        {projects.isPending ? (
          <Notice>Loading projects…</Notice>
        ) : projects.isError ? (
          <Notice retry={() => void projects.refetch()}>Could not load projects.</Notice>
        ) : projects.data.length ? (
          <ul className="grid gap-2">
            {projects.data.map((project) => (
              <li key={project.id}>
                <ProjectLink project={project} workspaceId={workspaceId} />
              </li>
            ))}
          </ul>
        ) : (
          <Notice>
            Connect a runner and link a repository with <code>kipivo link</code> to add a project.
          </Notice>
        )}
      </section>
      <Dispatch key={workspaceId} workspaceId={workspaceId} />
    </div>
  );
}

function ProjectLink({ project, workspaceId }: { project: Project; workspaceId: string }) {
  const {
    navigation: { Link },
  } = useWorkbench();
  return (
    <Link href={workbenchPaths.project(workspaceId, project.id)} className={row}>
      <span className="font-semibold">{project.name}</span>
      <span className="mt-1 block font-mono text-xs break-all text-muted-foreground">
        {project.defaultBranch}
      </span>
    </Link>
  );
}

export function Tasks({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  const {
    client,
    navigation: { Link },
  } = useWorkbench();
  const project = useQuery({
    ...client.queries.projects(workspaceId),
    select: (data) => data.find((item) => item.id === projectId) ?? null,
  });
  const tasks = useQuery(client.queries.tasks(workspaceId, projectId));
  const pageTitle = project.data?.name ?? "Project";
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
      <section className="grid gap-4">
        <Title>{pageTitle}</Title>
        <h2 className="text-lg font-semibold">Tasks</h2>
        {tasks.isPending ? (
          <Notice>Loading tasks…</Notice>
        ) : tasks.isError ? (
          <Notice retry={() => void tasks.refetch()}>Could not load tasks.</Notice>
        ) : tasks.data.length ? (
          <ul className="grid gap-2">
            {tasks.data.map((task) => (
              <li key={task.id}>
                <Link href={workbenchPaths.task(workspaceId, projectId, task.id)} className={row}>
                  {task.title}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Notice>No tasks have been dispatched for this project.</Notice>
        )}
      </section>
      <Dispatch key={projectId} workspaceId={workspaceId} only={projectId} />
    </div>
  );
}
