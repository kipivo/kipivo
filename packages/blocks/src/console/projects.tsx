import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { mergeStrategy, type RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHost } from "../host";
import { Notice } from "../notice";
import { consolePaths } from "../console-paths";
import { useAction, useMessages } from "../shared";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { row, Title } from "./presentation";
import { RepositoryScan } from "./repository-scan";
import { ProjectDefaults } from "./project-defaults";
import { ProjectPathRules } from "./project-path-rules";
import { ProjectReviewerSetting } from "./project-reviewer-setting";

type Project = RpcOutput["projects"]["list"][number];

export function Projects({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { bindLocalRepository } = useHost();
  const locale = useLocale();
  const messages = { locale };
  const cache = useQueryClient();
  const projects = useQuery(client.queries.projects(workspaceId));
  const action = useAction();
  const [linked, setLinked] = useState(false);

  function link() {
    if (!bindLocalRepository) return;
    void action.perform(async () => {
      setLinked(false);
      const projectId = await bindLocalRepository(workspaceId, m.projectLink({}, messages));
      if (!projectId) return;
      await Promise.all([
        cache.invalidateQueries({ queryKey: keys.projects(workspaceId), exact: true }),
        cache.invalidateQueries({ queryKey: keys.bindings(workspaceId, projectId) }),
      ]);
      setLinked(true);
    });
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
      <section className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Title>{bindLocalRepository ? m.workspaceProjects({}, messages) : "Projects"}</Title>
          {bindLocalRepository && (
            <Button size="sm" disabled={action.pending} onClick={link}>
              {action.pending ? m.projectLinkPending({}, messages) : m.projectLink({}, messages)}
            </Button>
          )}
        </div>
        <RepositoryScan key={workspaceId} workspaceId={workspaceId} />
        {action.error !== null && (
          <p role="alert" className="text-sm text-danger">
            {linkError(action.error)({}, messages)}
          </p>
        )}
        {linked && (
          <p role="status" className="text-sm text-positive">
            {m.projectLinkSucceeded({}, messages)}
          </p>
        )}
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
            {bindLocalRepository ? (
              m.projectLinkEmpty({}, messages)
            ) : (
              <>
                Connect a runner and link a repository with <code>kipivo link</code> to add a
                project.
              </>
            )}
          </Notice>
        )}
      </section>
      <Dispatch key={workspaceId} workspaceId={workspaceId} />
    </div>
  );
}

function linkError(error: unknown) {
  switch (error) {
    case "invalidRepository":
      return m.projectLinkInvalidRepository;
    case "runnerUnavailable":
      return m.projectLinkRunnerUnavailable;
    case "workspaceMismatch":
      return m.projectLinkWorkspaceMismatch;
    case "signInRequired":
      return m.projectLinkSignInRequired;
    default:
      return m.projectLinkFailed;
  }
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
            <ProjectDefaults key={project.data.id + ":defaults"} project={project.data} />
            <ProjectPathRules
              key={projectId + ":path-rules"}
              projectId={projectId}
              workspaceId={workspaceId}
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
