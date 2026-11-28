import type { ClientOptions } from "@kipivo/client";
import { keys, useKipivoClient, useRealtime, type KipivoClient } from "@kipivo/client/react";
import { createI18n, localeForLanguageTag } from "@kipivo/i18n";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, ToastProvider, TooltipProvider } from "@kipivo/ui";
import { I18nProvider } from "@lingui/react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { AgentTimeline } from "./agent-timeline";
import { CommandBar, type DispatchInput, type DispatchProject } from "./command-bar";
import { DiffReviewPane } from "./diff-review-pane";
import { HostProvider, useHost, type HostCapabilities } from "./host";
import { Notice } from "./notice";
import { useMessages } from "./shared";
import { workbenchPaths } from "./workbench-paths";
import { WorkspaceCommand } from "./workspace-command";

type Project = RpcOutput["projects"]["list"][number];
type Runner = RpcOutput["runners"]["list"][number];
export interface WorkbenchHost {
  client: ClientOptions;
  capabilities: HostCapabilities;
  onForeground: (refresh: () => void) => () => void;
}

export interface WorkbenchNavigation {
  Link: ComponentType<{ href: string; exact?: boolean; className?: string; children: ReactNode }>;
  navigate: (href: string, options?: { replace?: boolean }) => Promise<void>;
}

const WorkbenchContext = createContext<{
  client: KipivoClient;
  onForeground: WorkbenchHost["onForeground"];
  navigation: WorkbenchNavigation;
} | null>(null);

export function useWorkbench() {
  const context = useContext(WorkbenchContext);
  if (!context) throw new Error("Missing WorkbenchProvider");
  return context;
}

export function WorkbenchProvider({
  host,
  navigation,
  children,
}: {
  host: WorkbenchHost;
  navigation: WorkbenchNavigation;
  children: ReactNode;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
      }),
  );
  const [i18n] = useState(() => createI18n());
  useEffect(() => {
    // Match server rendering on the first paint, then use the host’s language.
    const locale = localeForLanguageTag(navigator.language);
    if (locale !== i18n.locale) i18n.activate(locale);
  }, [i18n]);
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        <HostProvider capabilities={host.capabilities}>
          <TooltipProvider>
            <WorkbenchClientProvider host={host} navigation={navigation}>
              {children}
            </WorkbenchClientProvider>
          </TooltipProvider>
        </HostProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

function WorkbenchClientProvider({
  host,
  navigation,
  children,
}: {
  host: WorkbenchHost;
  navigation: WorkbenchNavigation;
  children: ReactNode;
}) {
  const client = useKipivoClient(host.client);
  const { t } = useMessages();
  return (
    <WorkbenchContext.Provider value={{ client, onForeground: host.onForeground, navigation }}>
      <ToastProvider label={t("toast.label")} closeLabel={t("toast.close")}>
        {children}
      </ToastProvider>
    </WorkbenchContext.Provider>
  );
}

const row =
  "block rounded-control border border-line bg-panel px-4 py-3 hover:border-primary focus-visible:outline-2 focus-visible:outline-primary";
const nav =
  "rounded-control px-3 py-2 text-sm font-medium text-muted-foreground hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-primary";

export function WorkbenchHeader() {
  const {
    navigation: { Link },
  } = useWorkbench();
  const { signOut } = useHost();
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
              Sign-out failed.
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
              Sign out
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <h1 className="text-3xl font-semibold tracking-tight">{children}</h1>;
}

export function WorkspaceIndex() {
  const {
    client,
    navigation: { Link },
  } = useWorkbench();
  const workspaces = useQuery(client.queries.workspaces());
  return (
    <section className="grid gap-5">
      <Title>Workspaces</Title>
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
          Projects
        </Link>
        <Link href={workbenchPaths.bots(workspaceId)} className={nav}>
          {t("bot.title")}
        </Link>
        <Link href={workbenchPaths.activity(workspaceId)} className={nav}>
          {t("activity.title")}
        </Link>
        <Link href={workbenchPaths.runners(workspaceId)} className={nav}>
          Runners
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

function useInventory(workspaceId: string) {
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

function Dispatch({
  workspaceId,
  only,
  onDispatched,
}: {
  workspaceId: string;
  only?: string;
  onDispatched?: () => void;
}) {
  const { client } = useWorkbench();
  const inventory = useInventory(workspaceId);
  const {
    navigation: { navigate },
  } = useWorkbench();
  const cache = useQueryClient();
  const projects: DispatchProject[] = inventory.projects
    .filter((project) => !only || only === project.id)
    .map((project) => {
      const bound = new Set(
        inventory.bindings
          .filter((binding) => binding.projectId === project.id)
          .map((binding) => binding.runnerId),
      );
      const names = new Set(
        inventory.runners
          .filter((runner) => runner.online && bound.has(runner.id))
          .flatMap((runner) => runner.capabilities?.executors ?? []),
      );
      return {
        id: project.id,
        name: project.name,
        executors: [...names].sort().map((name) => ({ name })),
      };
    });
  // Retain the created task if the run request fails, so submitting again does not duplicate it.
  const [draft, setDraft] = useState<{ projectId: string; prompt: string; taskId: string }>();
  async function dispatch({ projectId, executor, model, prompt }: DispatchInput) {
    let taskId =
      draft?.projectId === projectId && draft.prompt === prompt ? draft.taskId : undefined;
    if (!taskId) {
      const title = Array.from(prompt.trim().split("\n", 1)[0] ?? "")
        .slice(0, 100)
        .join("");
      const task = await client.rpc.tasks.create({ projectId, title, prompt });
      taskId = task.id;
      setDraft({ projectId, prompt, taskId });
      void cache.invalidateQueries({ queryKey: keys.tasks(workspaceId, projectId) });
    }
    await client.rpc.runs.create({ taskId, executor, model });
    setDraft(undefined);
    void cache.invalidateQueries({ queryKey: keys.runs(workspaceId, taskId) });
    await navigate(workbenchPaths.task(workspaceId, projectId, taskId));
    onDispatched?.();
  }
  if (inventory.error)
    return <Notice retry={inventory.refresh}>Could not load dispatch options.</Notice>;
  if (inventory.pending) return <Notice>Loading dispatch options…</Notice>;
  return <CommandBar projects={projects} onDispatch={dispatch} embedded={!!onDispatched} />;
}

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

export function Task({
  workspaceId,
  projectId,
  taskId,
  runId: selection,
}: {
  workspaceId: string;
  projectId: string;
  taskId: string;
  runId?: string;
}) {
  const {
    client,
    navigation: { Link, navigate },
  } = useWorkbench();
  const task = useQuery({
    ...client.queries.tasks(workspaceId, projectId),
    select: (data) => data.find((item) => item.id === taskId) ?? null,
  });
  const runs = useQuery({
    ...client.queries.runs(workspaceId, taskId),
    enabled: Boolean(task.data),
  });
  const history = [...(runs.data ?? [])].reverse();
  const taskPath = workbenchPaths.task(workspaceId, projectId, taskId);
  const runId = selection ? history.find((run) => run.id === selection)?.id : history.at(-1)?.id;
  return (
    <section className="grid gap-5">
      <Link
        href={workbenchPaths.project(workspaceId, projectId)}
        className="w-fit text-sm text-primary underline"
      >
        Back to tasks
      </Link>
      <Title>{task.data?.title ?? "Task"}</Title>
      {task.isError ? (
        <Notice retry={() => void task.refetch()}>Could not load the task.</Notice>
      ) : task.isPending ? (
        <Notice>Loading task…</Notice>
      ) : task.data ? (
        <>
          {task.data.prompt !== task.data.title && (
            <p className="max-w-prose whitespace-pre-wrap text-muted-foreground">
              {task.data.prompt}
            </p>
          )}
          {history.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="run-history" className="text-sm font-semibold">
                Run history
              </label>
              <select
                id="run-history"
                value={selection ?? ""}
                className="rounded-control border border-line bg-panel px-2 py-1"
                onChange={(event) => {
                  const id = event.target.value;
                  void navigate(
                    id ? workbenchPaths.run(workspaceId, projectId, taskId, id) : taskPath,
                  );
                }}
              >
                <option value="">Latest run</option>
                {history.map((run, index) => (
                  <option key={run.id} value={run.id}>
                    Run {index + 1}
                  </option>
                ))}
              </select>
            </div>
          )}
          {runs.isError ? (
            <Notice retry={() => void runs.refetch()}>Could not load runs.</Notice>
          ) : runs.isPending ? (
            <Notice>Loading runs…</Notice>
          ) : runId ? (
            <RunDetail
              key={runId}
              workspaceId={workspaceId}
              runId={runId}
              showLatest={() => {
                if (selection) void navigate(taskPath, { replace: true });
              }}
            />
          ) : (
            <Notice>
              {selection ? "Run not found in this task." : "This task has no runs yet."}
            </Notice>
          )}
          <details className="max-w-xl rounded-panel border border-line bg-panel">
            <summary className="cursor-pointer rounded-panel px-4 py-3 text-sm font-semibold">
              Dispatch another task
            </summary>
            <div className="px-3 pb-3">
              <Dispatch key={taskId} workspaceId={workspaceId} only={projectId} />
            </div>
          </details>
        </>
      ) : (
        <Notice>Task not found in this project.</Notice>
      )}
    </section>
  );
}

function RunDetail({
  workspaceId,
  runId,
  showLatest,
}: {
  workspaceId: string;
  runId: string;
  showLatest: () => void;
}) {
  const { client, onForeground } = useWorkbench();
  const cache = useQueryClient();
  const run = useQuery(client.queries.run(workspaceId, runId));
  const events = useQuery(client.queries.events(workspaceId, runId));
  const artifacts = useQuery(client.queries.artifacts(workspaceId, runId));
  useRealtime(client, { workspaceId, runIds: [runId], onForeground });
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
  };
  if (run.isError || events.isError || artifacts.isError)
    return <Notice retry={refresh}>Could not load run details.</Notice>;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.2fr)]">
      <AgentTimeline
        run={run.data}
        events={events.data}
        onCancel={async (input) => {
          await client.rpc.runs.cancel(input);
          refresh();
        }}
        onRetry={async (input) => {
          await client.rpc.runs.retry(input);
          showLatest();
          refresh();
        }}
      />
      <DiffReviewPane
        run={run.data}
        artifacts={artifacts.data}
        onApprove={async (input) => {
          await client.rpc.runs.approve(input);
          refresh();
        }}
        onReject={async (input) => {
          await client.rpc.runs.reject(input);
          showLatest();
          refresh();
        }}
      />
    </div>
  );
}

export function Runners({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useWorkbench();
  const inventory = useInventory(workspaceId);
  const revoke = useMutation({
    mutationFn: (runnerId: string) => client.rpc.runners.revoke({ runnerId }),
    onSuccess: inventory.refresh,
  });
  const [confirm, setConfirm] = useState<string>();
  return (
    <section className="grid gap-5">
      <Title>Runners</Title>
      {inventory.error ? (
        <Notice retry={inventory.refresh}>Could not load runners or their project bindings.</Notice>
      ) : inventory.pending ? (
        <Notice>Loading runners…</Notice>
      ) : inventory.runners.length ? (
        <ul className="grid gap-3">
          {inventory.runners.map((runner) => (
            <li
              key={runner.id}
              className="grid gap-3 rounded-panel border border-line bg-panel p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
            >
              <div>
                <h2 className="font-semibold">{runner.name}</h2>
                <RunnerStatus runner={runner} />
              </div>
              <div>
                <p className="text-sm font-medium">Bound projects</p>
                <ul className="mt-1 grid gap-1 text-sm text-muted-foreground">
                  {inventory.projects
                    .filter((project) =>
                      inventory.bindings.some(
                        (binding) =>
                          binding.runnerId === runner.id && binding.projectId === project.id,
                      ),
                    )
                    .map((project) => (
                      <li key={project.id}>
                        <Link
                          href={workbenchPaths.project(workspaceId, project.id)}
                          className="text-primary underline"
                        >
                          {project.name}
                        </Link>
                      </li>
                    ))}
                </ul>
                {!inventory.bindings.some((binding) => binding.runnerId === runner.id) && (
                  <p className="mt-1 text-sm text-muted-foreground">No project bindings</p>
                )}
              </div>
              <div className="flex flex-wrap items-start gap-2">
                {runner.tokenPrefix &&
                  (confirm === runner.id ? (
                    <>
                      <Button
                        size="sm"
                        disabled={revoke.isPending}
                        onClick={() =>
                          revoke.mutate(runner.id, { onSuccess: () => setConfirm(undefined) })
                        }
                      >
                        Confirm revoke
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={revoke.isPending}
                        onClick={() => setConfirm(undefined)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      disabled={revoke.isPending}
                      onClick={() => {
                        revoke.reset();
                        setConfirm(runner.id);
                      }}
                    >
                      Revoke token
                    </Button>
                  ))}
                {revoke.isError && confirm === runner.id && (
                  <p role="alert" className="text-sm text-danger">
                    Could not revoke the token.
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Notice>
          No runners registered. Use <code>kipivo login</code> to connect a machine.
        </Notice>
      )}
    </section>
  );
}

function RunnerStatus({ runner }: { runner: Runner }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <span className={runner.online ? "text-positive" : "text-muted-foreground"}>
        {runner.online ? "Online" : "Offline"}
      </span>
      <span className="text-muted-foreground">
        {runner.lastSeenAt ? (
          <>
            Last seen{" "}
            <time dateTime={runner.lastSeenAt}>{new Date(runner.lastSeenAt).toLocaleString()}</time>
          </>
        ) : (
          "Never connected"
        )}
      </span>
      {!runner.tokenPrefix && <span className="text-danger">Token revoked</span>}
    </div>
  );
}
