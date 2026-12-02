import { readRunEvents } from "./run-events";
import type { RpcOutput } from "@kipivo/protocol";
import { queryOptions, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { ClientOptions, KipivoRpc } from "./transport";
import { createTransport } from "./transport";
import { subscribeToInvalidations, type Topic } from "./sse";

const root = ["kipivo"] as const;
const workspace = (workspaceId: string) => [...root, "workspace", workspaceId] as const;
const run = (workspaceId: string, runId: string) =>
  [...workspace(workspaceId), "run", runId] as const;
export const keys = {
  root,
  fileLibrary: (workspaceId: string) => [...workspace(workspaceId), "files"] as const,
  workspaces: [...root, "workspaces"] as const,
  workspace,
  bots: (ws: string) => [...workspace(ws), "bots"] as const,
  bot: (ws: string, botId: string) => [...workspace(ws), "bots", botId] as const,
  botActivity: (ws: string) => [...workspace(ws), "bot-activity"] as const,
  botMessages: (ws: string, botId: string, before?: string) =>
    [...workspace(ws), "bots", botId, "messages", before ?? null] as const,
  botApprovals: (ws: string, botId: string) =>
    [...workspace(ws), "bots", botId, "approvals"] as const,
  approval: (ws: string, approvalId: string) => [...workspace(ws), "approval", approvalId] as const,
  approvalRules: (ws: string) => [...workspace(ws), "approval-rules"] as const,
  routines: (ws: string, botId: string) => [...workspace(ws), "bots", botId, "routines"] as const,
  workspaceRoutines: (ws: string) => [...workspace(ws), "routines"] as const,
  memories: (ws: string, botId?: string) => [...workspace(ws), "memories", botId ?? null] as const,
  skills: (ws: string) => [...workspace(ws), "skills"] as const,
  channels: (ws: string, botId: string) => [...workspace(ws), "bots", botId, "channels"] as const,
  runners: (ws: string) => [...workspace(ws), "runners"] as const,
  projects: (ws: string) => [...workspace(ws), "projects"] as const,
  bindings: (ws: string, projectId: string) =>
    [...workspace(ws), "projects", projectId, "bindings"] as const,
  tasks: (ws: string, projectId: string) => [...workspace(ws), "tasks", projectId] as const,
  runs: (ws: string, taskId: string) => [...workspace(ws), "runs", taskId] as const,
  run,
  runApprovals: (ws: string, runId: string) => [...run(ws, runId), "approvals"] as const,
  detail: (ws: string, runId: string) => [...run(ws, runId), "detail"] as const,
  reviewComments: (ws: string, runId: string) => [...run(ws, runId), "reviewComments"] as const,
  artifacts: (ws: string, runId: string) => [...run(ws, runId), "artifacts"] as const,
  events: (ws: string, runId: string) => [...run(ws, runId), "events"] as const,
};

function queries(rpc: KipivoRpc, queryClient: QueryClient) {
  return {
    workspaces: () =>
      queryOptions({
        queryKey: keys.workspaces,
        queryFn: ({ signal }) => rpc.workspaces.list({}, { signal }),
      }),
    bots: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.bots(workspaceId),
        queryFn: ({ signal }) => rpc.bots.list({ workspaceId }, { signal }),
      }),
    bot: (workspaceId: string, botId: string) =>
      queryOptions({
        queryKey: keys.bot(workspaceId, botId),
        queryFn: ({ signal }) => rpc.bots.get({ botId }, { signal }),
      }),
    botActivity: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.botActivity(workspaceId),
        queryFn: ({ signal }) => rpc.bots.activity({ workspaceId }, { signal }),
      }),
    botRuns: (workspaceId: string, botId: string, limit: number) =>
      queryOptions({
        queryKey: [...workspace(workspaceId), "bot-runs", botId, limit],
        queryFn: async ({ signal }) =>
          (await rpc.runs.listWorkspace({ workspaceId, botId, limit }, { signal })).filter(
            (run) => run.botId === botId,
          ),
      }),
    botMessages: (workspaceId: string, botId: string, before?: string) =>
      queryOptions({
        queryKey: keys.botMessages(workspaceId, botId, before),
        queryFn: ({ signal }) => rpc.messages.list({ botId, before }, { signal }),
      }),
    botApprovals: (workspaceId: string, botId: string) =>
      queryOptions({
        queryKey: keys.botApprovals(workspaceId, botId),
        queryFn: ({ signal }) => rpc.approvals.list({ botId }, { signal }),
      }),
    runApprovals: (workspaceId: string, runId: string) =>
      queryOptions({
        queryKey: keys.runApprovals(workspaceId, runId),
        queryFn: ({ signal }) => rpc.approvals.listRun({ runId }, { signal }),
      }),
    approval: (workspaceId: string, approvalId: string) =>
      queryOptions({
        queryKey: keys.approval(workspaceId, approvalId),
        queryFn: ({ signal }) => rpc.approvals.get({ approvalId }, { signal }),
      }),
    approvalRules: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.approvalRules(workspaceId),
        queryFn: ({ signal }) => rpc.approvalRules.list({ workspaceId }, { signal }),
      }),
    routines: (workspaceId: string, botId: string) =>
      queryOptions({
        queryKey: keys.routines(workspaceId, botId),
        queryFn: ({ signal }) => rpc.routines.list({ botId }, { signal }),
      }),
    workspaceRoutines: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.workspaceRoutines(workspaceId),
        queryFn: ({ signal }) => rpc.routines.listWorkspace({ workspaceId }, { signal }),
      }),
    memories: (workspaceId: string, botId?: string) =>
      queryOptions({
        queryKey: keys.memories(workspaceId, botId),
        queryFn: ({ signal }) => rpc.memories.list({ workspaceId, botId }, { signal }),
      }),
    skills: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.skills(workspaceId),
        queryFn: ({ signal }) => rpc.skills.list({ workspaceId }, { signal }),
      }),
    channels: (workspaceId: string, botId: string) =>
      queryOptions({
        queryKey: keys.channels(workspaceId, botId),
        queryFn: ({ signal }) => rpc.channels.list({ botId }, { signal }),
      }),
    runners: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.runners(workspaceId),
        queryFn: ({ signal }) => rpc.runners.list({ workspaceId }, { signal }),
      }),
    projects: (workspaceId: string) =>
      queryOptions({
        queryKey: keys.projects(workspaceId),
        queryFn: ({ signal }) => rpc.projects.list({ workspaceId }, { signal }),
      }),
    bindings: (workspaceId: string, projectId: string) =>
      queryOptions({
        queryKey: keys.bindings(workspaceId, projectId),
        queryFn: ({ signal }) => rpc.binding.list({ projectId }, { signal }),
      }),
    tasks: (workspaceId: string, projectId: string) =>
      queryOptions({
        queryKey: keys.tasks(workspaceId, projectId),
        queryFn: ({ signal }) => rpc.tasks.list({ projectId }, { signal }),
      }),
    runs: (workspaceId: string, taskId: string) =>
      queryOptions({
        queryKey: keys.runs(workspaceId, taskId),
        queryFn: ({ signal }) => rpc.runs.list({ taskId }, { signal }),
      }),
    run: (workspaceId: string, runId: string) =>
      queryOptions({
        queryKey: keys.detail(workspaceId, runId),
        queryFn: ({ signal }) => rpc.runs.get({ runId }, { signal }),
      }),
    reviewComments: (workspaceId: string, runId: string) =>
      queryOptions({
        queryKey: keys.reviewComments(workspaceId, runId),
        queryFn: ({ signal }) => rpc.runs.listReviewComments({ runId }, { signal }),
      }),
    artifacts: (workspaceId: string, runId: string) =>
      queryOptions({
        queryKey: keys.artifacts(workspaceId, runId),
        queryFn: ({ signal }) => rpc.runs.listArtifacts({ runId }, { signal }),
      }),
    events: (workspaceId: string, runId: string) => {
      const queryKey = keys.events(workspaceId, runId);
      return queryOptions({
        queryKey,
        queryFn: async ({ signal }) => {
          const cached = queryClient.getQueryData<RpcOutput["listEvents"]>(queryKey) ?? [];
          const events = await readRunEvents(rpc, runId, { afterSeq: cached.at(-1)?.seq, signal });
          return [...cached, ...events];
        },
      });
    },
  };
}

export interface RealtimeOptions {
  workspaceId: string;
  runIds?: readonly string[];
  /** Registers an activation callback and returns its unsubscribe function. */
  onForeground?: (refresh: () => void) => () => void;
  onError?: (error: unknown) => void;
}

export function createKipivoClient(options: ClientOptions, queryClient: QueryClient) {
  const transport = createTransport(options);
  const { rpc, openStream } = transport;

  function connect({ workspaceId, runIds = [], onForeground, onError }: RealtimeOptions) {
    const controller = new AbortController();
    const scope = workspace(workspaceId);
    let refreshAll = false;
    let workspaceDirty = false;
    const dirtyRuns = new Set<string>();
    let draining = false;

    async function invalidate(queryKey: QueryKey, workspaceListsOnly = false) {
      const filters = {
        queryKey,
        predicate: workspaceListsOnly
          ? (query: { queryKey: QueryKey }) => query.queryKey[3] !== "run"
          : undefined,
      };
      // An already-running fetch may have read its snapshot before this signal arrived.
      const alreadyFetching = queryClient.isFetching(filters) > 0;
      await queryClient.invalidateQueries(filters, { cancelRefetch: false });
      if (alreadyFetching && !controller.signal.aborted) {
        await queryClient.invalidateQueries(filters, { cancelRefetch: false });
      }
    }

    async function drain() {
      if (draining) return;
      draining = true;
      try {
        while (!controller.signal.aborted && (refreshAll || workspaceDirty || dirtyRuns.size)) {
          const all = refreshAll;
          const lists = workspaceDirty;
          const affectedRuns = [...dirtyRuns];
          refreshAll = workspaceDirty = false;
          dirtyRuns.clear();
          if (all) {
            await Promise.all([invalidate(scope), invalidate(keys.workspaces)]);
          } else {
            await Promise.all([
              ...(lists ? [invalidate(scope, true), invalidate(keys.workspaces)] : []),
              ...affectedRuns.map((id) => invalidate(run(workspaceId, id))),
            ]);
          }
        }
      } finally {
        draining = false;
      }
    }
    const requestDrain = () => void drain().catch(onError ?? (() => {}));
    const refresh = () => {
      refreshAll = true;
      requestDrain();
    };
    const unsubscribe = onForeground?.(refresh);
    const topics: Topic[] = [`workspace:${workspaceId}`, ...runIds.map((id): Topic => `run:${id}`)];
    void subscribeToInvalidations(openStream, {
      topics,
      signal: controller.signal,
      onConnect: refresh,
      onError,
      onInvalidate(topic) {
        if (topic.startsWith("workspace:")) workspaceDirty = true;
        else dirtyRuns.add(topic.slice("run:".length));
        requestDrain();
      },
    }).catch(onError ?? (() => {}));
    return () => {
      controller.abort();
      unsubscribe?.();
    };
  }

  return {
    rpc,
    files: transport.files,
    voice: transport.voice,
    exportWorkspace: transport.exportWorkspace,
    exportUsage: transport.exportUsage,
    diagnostics: transport.diagnostics,
    queries: queries(rpc, queryClient),
    connect,
  };
}
