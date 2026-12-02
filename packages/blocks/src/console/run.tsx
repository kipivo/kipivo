import * as m from "@kipivo/i18n/messages";
import { ApprovalCard } from "../bots/bot-approval-card";
import { RunControls } from "./run-controls";
import { keys, useRealtime } from "@kipivo/client/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Breadcrumb, BreadcrumbItem, Disclosure, Select } from "@kipivo/ui";
import { useMessages } from "../shared";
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
  const { locale } = useMessages();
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
      <header className="grid gap-2 border-b border-border pb-4">
        <Breadcrumb>
          <BreadcrumbItem>
            <Link
              href={consolePaths.workspace(workspaceId)}
              className="font-medium text-muted-foreground underline-offset-4 hover:underline"
            >
              {m.workspaceProjects({}, { locale })}
            </Link>
          </BreadcrumbItem>
          <BreadcrumbItem>
            <Link
              href={consolePaths.project(workspaceId, projectId)}
              className="font-medium underline-offset-4 hover:underline"
            >
              {m.runBackToTasks({}, { locale })}
            </Link>
          </BreadcrumbItem>
        </Breadcrumb>
        <Title>{task.data?.title ?? m.runTaskTitle({}, { locale })}</Title>
      </header>
      {task.isError ? (
        <Notice retry={() => void task.refetch()}>{m.runTaskFailed({}, { locale })}</Notice>
      ) : task.isPending ? (
        <Notice>{m.runTaskLoading({}, { locale })}</Notice>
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
                {m.runHistory({}, { locale })}
              </label>
              <Select
                id="run-history"
                size="sm"
                className="w-auto"
                value={selection ?? ""}
                items={[
                  { value: "", label: m.runLatest({}, { locale }) },
                  ...history.map((run, index) => ({
                    value: run.id,
                    label: m.runHistoryItem({ number: index + 1 }, { locale }),
                  })),
                ]}
                onValueChange={(id) => {
                  void navigate(
                    id ? consolePaths.run(workspaceId, projectId, taskId, id) : taskPath,
                  );
                }}
              />
            </div>
          )}
          {runs.isError ? (
            <Notice retry={() => void runs.refetch()}>{m.runHistoryFailed({}, { locale })}</Notice>
          ) : runs.isPending ? (
            <Notice>{m.runLoading({}, { locale })}</Notice>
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
            <Notice>{(selection ? m.runNotFound : m.runNoneForTask)({}, { locale })}</Notice>
          )}
          <Disclosure
            className="max-w-xl rounded-panel border border-border bg-card"
            summaryClassName="px-4 py-3 text-sm font-semibold"
            summary={m.runAnotherTask({}, { locale })}
          >
            <div className="px-3 pb-3">
              <Dispatch key={taskId} workspaceId={workspaceId} only={projectId} />
            </div>
          </Disclosure>
        </>
      ) : (
        <Notice>{m.runTaskMissing({}, { locale })}</Notice>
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
  const { locale } = useMessages();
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
    return <Notice retry={refresh}>{m.runDetailsFailed({}, { locale })}</Notice>;
  return (
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)]">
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
