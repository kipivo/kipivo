import type { RpcInput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { createKipivoClient, keys, type RealtimeOptions } from "./queries";
import type { ClientOptions } from "./transport";

export { createKipivoClient, keys, type RealtimeOptions } from "./queries";
export type KipivoClient = ReturnType<typeof createKipivoClient>;

/** Keep options stable between renders and use a separate QueryClient per signed-in session. */
export function useKipivoClient(options: ClientOptions) {
  const queryClient = useQueryClient();
  return useMemo(() => createKipivoClient(options, queryClient), [options, queryClient]);
}

export function useRealtime(client: KipivoClient, options: RealtimeOptions) {
  const { workspaceId, onForeground, onError } = options;
  const runIds = [...new Set(options.runIds)].sort().join(",");
  useEffect(
    () =>
      client.connect({
        workspaceId,
        runIds: runIds ? runIds.split(",") : [],
        onForeground,
        onError,
      }),
    [client, workspaceId, runIds, onForeground, onError],
  );
}

export const useWorkspaces = (client: KipivoClient) => useQuery(client.queries.workspaces());
export const useWorkspaceRoutines = (client: KipivoClient, workspaceId: string) =>
  useQuery(client.queries.workspaceRoutines(workspaceId));
export const useRunners = (client: KipivoClient, workspaceId: string) =>
  useQuery(client.queries.runners(workspaceId));
export const useProjects = (client: KipivoClient, workspaceId: string) =>
  useQuery(client.queries.projects(workspaceId));
export const useTasks = (client: KipivoClient, workspaceId: string, projectId: string) =>
  useQuery(client.queries.tasks(workspaceId, projectId));
export const useRuns = (client: KipivoClient, workspaceId: string, taskId: string) =>
  useQuery(client.queries.runs(workspaceId, taskId));
export const useRun = (client: KipivoClient, workspaceId: string, runId: string) =>
  useQuery(client.queries.run(workspaceId, runId));
export const useArtifacts = (client: KipivoClient, workspaceId: string, runId: string) =>
  useQuery(client.queries.artifacts(workspaceId, runId));
export const useEvents = (client: KipivoClient, workspaceId: string, runId: string) =>
  useQuery(client.queries.events(workspaceId, runId));

function useWorkspaceMutation<Input, Output>(
  workspaceId: string,
  mutationFn: (input: Input) => Promise<Output>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.workspace(workspaceId) }),
  });
}

export const useCreateTask = (client: KipivoClient, ws: string) =>
  useWorkspaceMutation(ws, (input: RpcInput["tasks"]["create"]) => client.rpc.tasks.create(input));
export const useCreateRun = (client: KipivoClient, ws: string) =>
  useWorkspaceMutation(ws, (input: RpcInput["runs"]["create"]) => client.rpc.runs.create(input));
export const useApproveRun = (client: KipivoClient, ws: string) =>
  useWorkspaceMutation(ws, (input: RpcInput["runs"]["approve"]) => client.rpc.runs.approve(input));
export const useRejectRun = (client: KipivoClient, ws: string) =>
  useWorkspaceMutation(ws, (input: RpcInput["runs"]["reject"]) => client.rpc.runs.reject(input));
export const useCancelRun = (client: KipivoClient, ws: string) =>
  useWorkspaceMutation(ws, (input: RpcInput["runs"]["cancel"]) => client.rpc.runs.cancel(input));
export const useRetryRun = (client: KipivoClient, ws: string) =>
  useWorkspaceMutation(ws, (input: RpcInput["runs"]["retry"]) => client.rpc.runs.retry(input));

export {
  framePosition,
  sandboxFrameUri,
  sandboxKeys,
  useSandboxRoom,
  type SandboxFrame,
} from "./sandbox-room";

export { useProjectReviews } from "./project-reviews";
