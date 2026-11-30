import { ApprovalCard } from "../bots/bot-approval-card";
import { RunControls } from "./run-controls";
import { keys, useRealtime } from "@kipivo/client/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AgentTimeline } from "../timeline/agent-timeline";
import { DiffReviewPane } from "../review/diff-review-pane";
import { Notice } from "../notice";
import { consolePaths } from "../console-paths";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { Title } from "./presentation";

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
  } = useConsole();
  const task = useQuery({
    ...client.queries.tasks(workspaceId, projectId),
    select: (data) => data.find((item) => item.id === taskId) ?? null,
  });
  const runs = useQuery({
    ...client.queries.runs(workspaceId, taskId),
    enabled: Boolean(task.data),
  });
  const history = [...(runs.data ?? [])].reverse();
  const taskPath = consolePaths.task(workspaceId, projectId, taskId);
  const runId = selection ? history.find((run) => run.id === selection)?.id : history.at(-1)?.id;
  return (
    <section className="grid gap-5">
      <Link
        href={consolePaths.project(workspaceId, projectId)}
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
                    id ? consolePaths.run(workspaceId, projectId, taskId, id) : taskPath,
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
              showRun={(id) => void navigate(consolePaths.run(workspaceId, projectId, taskId, id))}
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
  showRun,
}: {
  workspaceId: string;
  runId: string;
  showLatest: () => void;
  showRun: (runId: string) => void;
}) {
  const { client, onForeground } = useConsole();
  const cache = useQueryClient();
  const run = useQuery(client.queries.run(workspaceId, runId));
  const events = useQuery(client.queries.events(workspaceId, runId));
  const approvals = useQuery(client.queries.runApprovals(workspaceId, runId));
  const artifacts = useQuery(client.queries.artifacts(workspaceId, runId));
  const reviewComments = useQuery({
    ...client.queries.reviewComments(workspaceId, runId),
    enabled: run.data?.status === "rejected",
  });
  useRealtime(client, { workspaceId, runIds: [runId], onForeground });
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
  };
  if (run.isError || events.isError || artifacts.isError || reviewComments.isError)
    return <Notice retry={refresh}>Could not load run details.</Notice>;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.2fr)]">
      <div className="grid min-w-0 content-start gap-3">
        {approvals.data
          ?.filter((approval) => approval.kind !== "merge_diff" && approval.status === "pending")
          .map((approval) => (
            <ApprovalCard key={approval.id} approval={approval} />
          ))}
        <RunControls workspaceId={workspaceId} run={run.data} />
        <AgentTimeline
          run={run.data}
          events={events.data}
          rawLog={artifacts.data?.find(({ kind }) => kind === "raw_log")}
          files={client.files}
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
      </div>
      <DiffReviewPane
        run={run.data}
        artifacts={artifacts.data}
        files={client.files}
        reviewComments={reviewComments.data}
        onResolveConflict={async (input) => {
          const next = await client.rpc.runs.resolveConflict(input);
          cache.setQueryData(client.queries.runs(workspaceId, next.taskId).queryKey, (items) => [
            next,
            ...(items ?? []).filter((item) => item.id !== next.id),
          ]);
          refresh();
          showRun(next.id);
        }}
        onApprove={async (input) => {
          await client.rpc.runs.approve(input);
          refresh();
        }}
        onReject={async (input) => {
          await client.rpc.runs.reject(input);
          showLatest();
          refresh();
        }}
        onFollowUp={async (input) => {
          await client.rpc.runs.followUp(input);
          showLatest();
          refresh();
        }}
        onRestoreCheckpoint={async (input) => {
          await client.rpc.runs.restoreCheckpoint(input);
          refresh();
        }}
      />
    </div>
  );
}
