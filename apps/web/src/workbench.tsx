import {
  AgentTimeline,
  CommandBar,
  DiffReviewPane,
  HostProvider,
  useHost,
  type DispatchInput,
  type DispatchProject,
  type HostCapabilities,
} from "@kipivo/blocks";
import type { ClientOptions } from "@kipivo/client";
import { keys, useKipivoClient, useRealtime, type KipivoClient } from "@kipivo/client/react";
import { createI18n } from "@kipivo/i18n";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, TooltipProvider } from "@kipivo/ui";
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
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { Notice } from "./landing";

type Project = RpcOutput["projects"]["list"][number];
type Runner = RpcOutput["runners"]["list"][number];
export interface WorkbenchHost {
  client: ClientOptions;
  capabilities: HostCapabilities;
  onForeground: (refresh: () => void) => () => void;
}

const rootRoute = createRootRouteWithContext<{
  client: KipivoClient;
  onForeground: WorkbenchHost["onForeground"];
}>()({
  component: Shell,
  notFoundComponent: () => <Notice>Page not found.</Notice>,
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: WorkspaceIndex,
});
const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "workspaces/$workspaceId",
  component: Workspace,
});
const projectsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/",
  component: Projects,
});
const projectRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "projects/$projectId",
  component: Tasks,
});
const taskRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "projects/$projectId/tasks/$taskId",
  component: Task,
});
const runnersRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "runners",
  component: Runners,
});
const routeTree = rootRoute.addChildren([
  indexRoute,
  workspaceRoute.addChildren([projectsRoute, projectRoute, taskRoute, runnersRoute]),
]);
const makeRouter = (client: KipivoClient, onForeground: WorkbenchHost["onForeground"]) =>
  createRouter({ routeTree, context: { client, onForeground } });
declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}

export function Workbench({ host }: { host: WorkbenchHost }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
      }),
  );
  const [i18n] = useState(() => createI18n());
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        <HostProvider capabilities={host.capabilities}>
          <TooltipProvider>
            <WorkbenchRouter host={host} />
          </TooltipProvider>
        </HostProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

function WorkbenchRouter({ host }: { host: WorkbenchHost }) {
  const client = useKipivoClient(host.client);
  const [router] = useState(() => makeRouter(client, host.onForeground));
  return <RouterProvider router={router} />;
}

const row =
  "block rounded-control border border-line bg-panel px-4 py-3 hover:border-accent focus-visible:outline-2 focus-visible:outline-accent";
const nav =
  "rounded-control px-3 py-2 text-sm font-medium text-muted hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent";

function Shell() {
  const { signOut } = useHost();
  const [action, setAction] = useState<"idle" | "pending" | "error">("idle");
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-panel focus:p-3"
      >
        Skip to content
      </a>
      <header className="border-b border-line bg-panel">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
          <Link to="/" className="font-mono text-lg font-semibold tracking-tight text-ink">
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
      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
    </>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <h1 className="text-3xl font-semibold tracking-tight">{children}</h1>;
}

function WorkspaceIndex() {
  const { client } = rootRoute.useRouteContext();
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
              <Link
                className={row}
                to="/workspaces/$workspaceId"
                params={{ workspaceId: workspace.id }}
              >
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

function Workspace() {
  const { client, onForeground } = rootRoute.useRouteContext();
  const params = workspaceRoute.useParams();
  useRealtime(client, { workspaceId: params.workspaceId, onForeground });
  return (
    <>
      <nav aria-label="Workspace" className="mb-6 flex flex-wrap gap-1 border-b border-line pb-3">
        <Link
          to="/workspaces/$workspaceId"
          params={params}
          className={nav}
          activeOptions={{ exact: true }}
        >
          Projects
        </Link>
        <Link to="/workspaces/$workspaceId/runners" params={params} className={nav}>
          Runners
        </Link>
      </nav>
      <Outlet />
    </>
  );
}

function useInventory(workspaceId: string) {
  const { client } = rootRoute.useRouteContext();
  const projects = useQuery(client.queries.projects(workspaceId));
  const runners = useQuery(client.queries.runners(workspaceId));
  const bindings = useQueries({
    queries: (projects.data ?? []).map((project) => ({
      queryKey: [...keys.projects(workspaceId), project.id, "bindings"],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.rpc.binding.list({ projectId: project.id }, { signal }),
    })),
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

function Dispatch({ workspaceId, only }: { workspaceId: string; only?: string }) {
  const { client } = rootRoute.useRouteContext();
  const inventory = useInventory(workspaceId);
  const navigate = workspaceRoute.useNavigate();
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
    await navigate({
      to: "/workspaces/$workspaceId/projects/$projectId/tasks/$taskId",
      params: { workspaceId, projectId, taskId },
    });
  }
  if (inventory.error)
    return <Notice retry={inventory.refresh}>Could not load dispatch options.</Notice>;
  if (inventory.pending) return <Notice>Loading dispatch options…</Notice>;
  return <CommandBar projects={projects} onDispatch={dispatch} />;
}

function Projects() {
  const { workspaceId } = projectsRoute.useParams();
  const { client } = rootRoute.useRouteContext();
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
  return (
    <Link
      to="/workspaces/$workspaceId/projects/$projectId"
      params={{ workspaceId, projectId: project.id }}
      className={row}
    >
      <span className="font-semibold">{project.name}</span>
      <span className="mt-1 block font-mono text-xs break-all text-muted">
        {project.defaultBranch}
      </span>
    </Link>
  );
}

function Tasks() {
  const params = projectRoute.useParams();
  const { workspaceId, projectId } = params;
  const { client } = rootRoute.useRouteContext();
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
                <Link
                  to="/workspaces/$workspaceId/projects/$projectId/tasks/$taskId"
                  params={{ ...params, taskId: task.id }}
                  className={row}
                >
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

function Task() {
  const { workspaceId, projectId, taskId } = taskRoute.useParams();
  const { client } = rootRoute.useRouteContext();
  const task = useQuery({
    ...client.queries.tasks(workspaceId, projectId),
    select: (data) => data.find((item) => item.id === taskId) ?? null,
  });
  const runs = useQuery({
    ...client.queries.runs(workspaceId, taskId),
    enabled: Boolean(task.data),
  });
  const [selection, setSelection] = useState<string>();
  const history = [...(runs.data ?? [])].reverse();
  const runId = history.find((run) => run.id === selection)?.id ?? history.at(-1)?.id;
  return (
    <section className="grid gap-5">
      <Link
        to="/workspaces/$workspaceId/projects/$projectId"
        params={{ workspaceId, projectId }}
        className="w-fit text-sm text-accent underline"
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
            <p className="max-w-prose whitespace-pre-wrap text-muted">{task.data.prompt}</p>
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
                onChange={(event) => setSelection(event.target.value || undefined)}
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
              showLatest={() => setSelection(undefined)}
            />
          ) : (
            <Notice>This task has no runs yet.</Notice>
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
  const { client, onForeground } = rootRoute.useRouteContext();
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

function Runners() {
  const { workspaceId } = runnersRoute.useParams();
  const { client } = rootRoute.useRouteContext();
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
                <ul className="mt-1 grid gap-1 text-sm text-muted">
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
                          to="/workspaces/$workspaceId/projects/$projectId"
                          params={{ workspaceId, projectId: project.id }}
                          className="text-accent underline"
                        >
                          {project.name}
                        </Link>
                      </li>
                    ))}
                </ul>
                {!inventory.bindings.some((binding) => binding.runnerId === runner.id) && (
                  <p className="mt-1 text-sm text-muted">No project bindings</p>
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
      <span className={runner.online ? "text-positive" : "text-muted"}>
        {runner.online ? "Online" : "Offline"}
      </span>
      <span className="text-muted">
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
