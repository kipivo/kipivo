import { mergeStrategy, type RpcOutput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@kipivo/ui";
import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { useState } from "react";
import { useMessages } from "../shared";
import { ProjectReviewerSetting } from "./project-reviewer-setting";
import { Notice } from "../notice";
import { consolePaths } from "../console-paths";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { row, Title } from "./presentation";

type Project = RpcOutput["projects"]["list"][number];

export function Projects({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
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
  } = useConsole();
  return (
    <Link href={consolePaths.project(workspaceId, project.id)} className={row}>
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
  } = useConsole();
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
        {project.data && (
          <>
            <MergeStrategySetting
              key={project.data.id}
              workspaceId={workspaceId}
              project={project.data}
            />
            <ProjectReviewerSetting
              key={`reviewer-${project.data.id}`}
              workspaceId={workspaceId}
              project={project.data}
            />
          </>
        )}
        <h2 className="text-lg font-semibold">Tasks</h2>
        {tasks.isPending ? (
          <Notice>Loading tasks…</Notice>
        ) : tasks.isError ? (
          <Notice retry={() => void tasks.refetch()}>Could not load tasks.</Notice>
        ) : tasks.data.length ? (
          <ul className="grid gap-2">
            {tasks.data.map((task) => (
              <li key={task.id}>
                <Link href={consolePaths.task(workspaceId, projectId, task.id)} className={row}>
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

function MergeStrategySetting({ workspaceId, project }: { workspaceId: string; project: Project }) {
  const { client } = useConsole();
  const { t, locale } = useMessages();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Project["mergeStrategy"]>();
  const strategy = draft ?? project.mergeStrategy;
  const update = useMutation({
    mutationFn: () =>
      client.rpc.projects.update({ projectId: project.id, mergeStrategy: strategy }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      setDraft(undefined);
    },
  });
  return (
    <form
      className="grid gap-2 rounded-panel border border-line bg-panel p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (strategy !== project.mergeStrategy && !update.isPending) update.mutate();
      }}
    >
      <label className="grid gap-1 text-sm font-semibold">
        {t("project.mergeStrategy")}
        <select
          className="rounded-control border border-line bg-panel p-2 text-ink"
          value={strategy}
          disabled={update.isPending}
          onChange={(event) => {
            const value = mergeStrategy.safeParse(event.target.value);
            if (value.success) {
              setDraft(value.data);
              update.reset();
            }
          }}
        >
          {mergeStrategy.options.map((option) => (
            <option key={option} value={option}>
              {t(`project.strategy.${option}`)}
            </option>
          ))}
        </select>
      </label>
      <Button
        size="sm"
        className="justify-self-start"
        type="submit"
        disabled={update.isPending || strategy === project.mergeStrategy}
      >
        {t("project.saveMergeStrategy")}
      </Button>
      {update.error && (
        <p role="alert" className="text-sm text-danger">
          {actionErrorMessage(update.error, locale)}
        </p>
      )}
      {update.isSuccess && (
        <p role="status" className="text-sm text-positive">
          {t("project.mergeStrategySaved")}
        </p>
      )}
    </form>
  );
}
