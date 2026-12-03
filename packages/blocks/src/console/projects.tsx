import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { mergeStrategy, type RpcOutput } from "@kipivo/protocol";
import {
  Button,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Select,
  Tabs,
} from "@kipivo/ui";
import {
  Add01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Folder01Icon,
  GitBranchIcon,
  Icon,
  Search01Icon,
  SentIcon,
} from "@kipivo/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useHost } from "../host";
import { Notice } from "../notice";
import { consolePaths } from "../console-paths";
import { useAction } from "../shared";
import { useConsole } from "./context";
import { Dispatch, type DispatchDraft } from "./dispatch";
import { row, Title } from "./presentation";
import { RepositoryScanResults, useRepositoryScan } from "./repository-scan";
import { ProjectDefaults } from "./project-defaults";
import { ProjectPathRules } from "./project-path-rules";
import { ProjectReviewerSetting } from "./project-reviewer-setting";

type Project = RpcOutput["projects"]["list"][number];

export function Projects({ workspaceId }: { workspaceId: string }) {
  return <WorkspaceProjects key={workspaceId} workspaceId={workspaceId} />;
}

function WorkspaceProjects({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { bindLocalRepository } = useHost();
  const { t } = useLocale();
  const cache = useQueryClient();
  const projects = useQuery(client.queries.projects(workspaceId));
  const action = useAction();
  const scan = useRepositoryScan(workspaceId);
  const [linked, setLinked] = useState(false);
  const [search, setSearch] = useState("");
  const [dispatchTarget, setDispatchTarget] = useState<{ open: boolean; projectId?: string }>({
    open: false,
  });
  const dispatchTrigger = useRef<HTMLButtonElement>(null);
  const dispatchDraftRef = useRef<DispatchDraft | undefined>(undefined);

  function link() {
    if (!bindLocalRepository) return;
    void action.perform(async () => {
      setLinked(false);
      const projectId = await bindLocalRepository(workspaceId, t(m.projectLink));
      if (!projectId) return;
      await Promise.all([
        cache.invalidateQueries({ queryKey: keys.projects(workspaceId), exact: true }),
        cache.invalidateQueries({ queryKey: keys.bindings(workspaceId, projectId) }),
      ]);
      setLinked(true);
    });
  }

  const query = search.trim().toLocaleLowerCase();
  const filtered = (projects.data ?? []).filter((project) =>
    query
      ? project.name.toLocaleLowerCase().includes(query) ||
        (project.defaultBranch ?? t(m.projectKindDirectory)).toLocaleLowerCase().includes(query)
      : true,
  );
  const canBindLocal = Boolean(bindLocalRepository || scan.available);

  return (
    <section className="mx-auto grid w-full max-w-4xl min-w-0 gap-5 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Title>{t(m.workspaceProjects)}</Title>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex h-9 w-full min-w-44 items-center gap-2 rounded-full border border-border bg-card px-3 focus-within:border-ring sm:w-56">
            <Icon
              icon={Search01Icon}
              size={15}
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
            <input
              type="search"
              aria-label={t(m.projectSearchPlaceholder)}
              placeholder={t(m.projectSearchPlaceholder)}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                type="button"
                aria-label={t(m.approvalCancel)}
                onClick={() => setSearch("")}
                className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Icon icon={Cancel01Icon} size={13} aria-hidden />
              </button>
            )}
          </div>
          {canBindLocal &&
            (bindLocalRepository && scan.available ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="sm"
                      variant="secondary"
                      className="rounded-full px-3.5"
                      disabled={action.pending || scan.pending}
                    >
                      <Icon icon={Folder01Icon} size={15} aria-hidden />
                      {t(action.pending ? m.projectLinkPending : m.projectLink)}
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={link}>
                    <Icon icon={Folder01Icon} size={15} aria-hidden />
                    {t(m.projectLink)}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void scan.scan()}>
                    <Icon icon={Search01Icon} size={15} aria-hidden />
                    {t(m.projectScanLocal)}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : bindLocalRepository ? (
              <Button
                size="sm"
                variant="secondary"
                className="rounded-full px-3.5"
                disabled={action.pending}
                onClick={link}
              >
                <Icon icon={Folder01Icon} size={15} aria-hidden />
                {t(action.pending ? m.projectLinkPending : m.projectLink)}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                className="rounded-full px-3.5"
                disabled={scan.pending}
                onClick={() => void scan.scan()}
              >
                <Icon icon={Search01Icon} size={15} aria-hidden />
                {t(m.projectScanLocal)}
              </Button>
            ))}
          <Button
            ref={dispatchTrigger}
            size="sm"
            variant="primary"
            className="rounded-full px-3.5"
            onClick={() => setDispatchTarget({ open: true })}
          >
            <Icon icon={Add01Icon} size={15} aria-hidden />
            {t(m.commandDispatch)}
          </Button>
        </div>
      </div>

      <RepositoryScanResults key={workspaceId} scan={scan} />

      {action.error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {t(linkError(action.error))}
        </p>
      )}
      {linked && (
        <p role="status" className="text-sm text-success">
          {t(m.projectLinkSucceeded)}
        </p>
      )}

      {projects.isPending ? (
        <Notice>{t(m.projectListLoading)}</Notice>
      ) : projects.isError ? (
        <Notice retry={() => void projects.refetch()} retryLabel={t(m.commonTryAgain)}>
          {t(m.projectListFailed)}
        </Notice>
      ) : projects.data.length ? (
        filtered.length ? (
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-3 border-b border-border/80 px-2 pb-2 text-xs font-medium text-muted-foreground">
              <span>{t(m.botName)}</span>
              <span className="pr-18">{t(m.botBranch)}</span>
            </div>
            <ul className="divide-y divide-border/60">
              {filtered.map((project) => (
                <ProjectRow
                  key={project.id}
                  project={project}
                  workspaceId={workspaceId}
                  onDispatch={() => setDispatchTarget({ open: true, projectId: project.id })}
                />
              ))}
            </ul>
          </div>
        ) : (
          <EmptyState title={t(m.projectSearchEmpty)} />
        )
      ) : (
        <EmptyState title={t(m.projectListEmpty)}>
          {t(bindLocalRepository ? m.projectLinkEmpty : m.projectLinkWithCli)}
        </EmptyState>
      )}

      <Dialog
        title={t(m.commandDispatch)}
        open={dispatchTarget.open}
        onOpenChange={(open) => setDispatchTarget((current) => ({ ...current, open }))}
        returnFocus={dispatchTrigger}
      >
        <Dispatch
          key={dispatchTarget.projectId ?? workspaceId}
          workspaceId={workspaceId}
          only={dispatchTarget.projectId}
          draftRef={dispatchDraftRef}
          onDispatched={() => setDispatchTarget({ open: false })}
        />
      </Dialog>
    </section>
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

function ProjectRow({
  project,
  workspaceId,
  onDispatch,
}: {
  project: Project;
  workspaceId: string;
  onDispatch: () => void;
}) {
  const {
    navigation: { Link },
  } = useConsole();
  const { t } = useLocale();
  return (
    <li className="group flex min-w-0 items-center gap-2 rounded-control px-2 py-2.5 transition-colors hover:bg-accent/55">
      <Link
        href={consolePaths.project(workspaceId, project.id)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-control py-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <Icon
          icon={Folder01Icon}
          size={17}
          aria-hidden
          className="shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {project.name}
        </span>
        {project.kind === "directory" || !project.defaultBranch ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-muted/70 px-2 py-0.5 text-xs text-muted-foreground">
            {t(m.projectKindDirectory)}
          </span>
        ) : (
          <span
            className="inline-flex min-w-0 max-w-28 shrink-0 items-center gap-1 font-mono text-xs text-muted-foreground sm:max-w-44"
            title={project.defaultBranch}
          >
            <Icon icon={GitBranchIcon} size={13} aria-hidden className="shrink-0" />
            <span className="truncate">{project.defaultBranch}</span>
          </span>
        )}
      </Link>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          size="sm"
          variant="ghost"
          className="size-8 px-0 text-muted-foreground opacity-75 transition-opacity group-hover:opacity-100 hover:text-foreground"
          aria-label={`${t(m.commandDispatch)} · ${project.name}`}
          title={t(m.commandDispatch)}
          onClick={onDispatch}
        >
          <Icon icon={SentIcon} size={15} aria-hidden />
        </Button>
        <Link
          href={consolePaths.project(workspaceId, project.id)}
          aria-label={project.name}
          className="inline-flex size-8 items-center justify-center rounded-control text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100 hover:bg-muted hover:text-foreground"
        >
          <Icon icon={ArrowRight01Icon} size={15} aria-hidden />
        </Link>
      </div>
    </li>
  );
}

export function Tasks({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t } = useLocale();
  const project = useQuery({
    ...client.queries.projects(workspaceId),
    select: (data) => data.find((item) => item.id === projectId) ?? null,
  });
  const tasks = useQuery(client.queries.tasks(workspaceId, projectId));
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
      <section className="grid min-w-0 gap-3 wrap-anywhere">
        <Title>{project.data?.name ?? t(m.commandProject)}</Title>
        <Tabs.Root key={projectId} defaultValue="tasks" className="grid min-w-0 gap-3">
          <Tabs.List aria-label={t(m.commandProject)}>
            <Tabs.Tab value="tasks">{t(m.projectTasks)}</Tabs.Tab>
            {project.data && <Tabs.Tab value="settings">{t(m.projectSettings)}</Tabs.Tab>}
            <Tabs.Indicator />
          </Tabs.List>
          <Tabs.Panel value="tasks">
            {tasks.isPending ? (
              <Notice>{t(m.projectTasksLoading)}</Notice>
            ) : tasks.isError ? (
              <Notice retry={() => void tasks.refetch()} retryLabel={t(m.commonTryAgain)}>
                {t(m.projectTasksFailed)}
              </Notice>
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
              <EmptyState title={t(m.projectTasksEmpty)} />
            )}
          </Tabs.Panel>
          {project.data && (
            <Tabs.Panel value="settings" keepMounted className="space-y-3">
              {project.data.kind === "directory" ? (
                <p className="rounded-panel border border-border bg-card p-4 text-sm text-muted-foreground sm:p-5">
                  {t(m.projectDirectorySettingsHint)}
                </p>
              ) : (
                <MergeStrategySetting workspaceId={workspaceId} project={project.data} />
              )}
              <ProjectReviewerSetting workspaceId={workspaceId} project={project.data} />
              <ProjectDefaults project={project.data} />
              <ProjectPathRules projectId={projectId} workspaceId={workspaceId} />
            </Tabs.Panel>
          )}
        </Tabs.Root>
      </section>
      <Dispatch key={projectId} workspaceId={workspaceId} only={projectId} />
    </div>
  );
}

const strategyLabels = {
  squash: m.projectStrategySquash,
  rebase: m.projectStrategyRebase,
  merge: m.projectStrategyMerge,
} satisfies Record<Project["mergeStrategy"], typeof m.projectStrategySquash>;

function MergeStrategySetting({ workspaceId, project }: { workspaceId: string; project: Project }) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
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
      className="grid gap-3 rounded-panel border border-border bg-card p-4 sm:p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (strategy !== project.mergeStrategy && !update.isPending) update.mutate();
      }}
    >
      <Select
        label={t(m.projectMergeStrategy)}
        value={strategy}
        disabled={update.isPending}
        items={mergeStrategy.options.map((value) => ({
          value,
          label: t(strategyLabels[value]),
        }))}
        onValueChange={(value) => {
          setDraft(value);
          update.reset();
        }}
      />
      <Button
        size="sm"
        className="justify-self-start"
        type="submit"
        disabled={update.isPending || strategy === project.mergeStrategy}
      >
        {t(m.projectSaveMergeStrategy)}
      </Button>
      {update.error && (
        <p role="alert" className="text-sm text-destructive">
          {actionErrorMessage(update.error, locale)}
        </p>
      )}
      {update.isSuccess && (
        <p role="status" className="text-sm text-success">
          {t(m.projectMergeStrategySaved)}
        </p>
      )}
    </form>
  );
}
