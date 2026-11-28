import {
  AgentTimeline,
  CommandBar,
  DiffReviewPane,
  type DispatchInput,
  type DispatchProject,
} from "@kipivo/blocks";
import { translate } from "@kipivo/i18n";
import { contract, type ErrorCode, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import fixture from "@kipivo/protocol/fixtures/workbench.json";
import { Badge, Tabs } from "@kipivo/ui";
import { useLingui } from "@lingui/react";
import { useEffect, useState } from "react";

type Run = RpcOutput["runs"]["get"];
type Artifact = RpcOutput["runs"]["listArtifacts"][number];
type Approval = RpcInput["runs"]["approve"];
const artifactSchema = contract.runs.listArtifacts["~orpc"].outputSchema;
const runSchema = contract.runs.get["~orpc"].outputSchema;
const eventSchema = contract.listEvents["~orpc"].outputSchema;
if (!artifactSchema || !runSchema || !eventSchema)
  throw new Error("Missing workbench fixture schemas");
const fixtures = {
  ...fixture,
  review: runSchema.parse(fixture.review),
  events: eventSchema.parse(fixture.events),
  artifacts: artifactSchema.parse(fixture.artifacts),
  emptyArtifacts: artifactSchema.parse(fixture.emptyArtifacts),
};

const projects: DispatchProject[] = fixtures.projects.map((project) => ({
  id: project.id,
  name: project.name,
  executors: fixtures.runner.capabilities.executors.map((name) => ({
    name,
    models: ["balanced", "compact"],
  })),
}));

function Workbench({
  initial = [],
  artifacts = fixtures.artifacts,
}: {
  initial?: readonly Run[];
  artifacts?: readonly Artifact[];
}) {
  const { i18n } = useLingui();
  const [runs, setRuns] = useState(initial);
  const [selected, setSelected] = useState(initial.at(-1)?.id);
  const [approval, setApproval] = useState<Approval>();
  const run = runs.find((item) => item.id === selected);
  const isRunning = run?.status === "running";
  const [visibleEvents, setVisibleEvents] = useState(1);
  useEffect(() => {
    if (!isRunning) return;
    setVisibleEvents(1);
    const timer = setInterval(
      () =>
        setVisibleEvents((visible) => {
          if (visible >= fixtures.events.length - 1) clearInterval(timer);
          return visible + 1;
        }),
      900,
    );
    return () => clearInterval(timer);
  }, [isRunning, selected]);

  function queue(
    { executor, model }: Pick<DispatchInput, "executor" | "model">,
    feedback: string | null = null,
    parentRunId: string | null = null,
  ) {
    const id = crypto.randomUUID();
    setRuns((current) => [
      ...current,
      {
        ...fixtures.review,
        id,
        parentRunId,
        executor,
        model: model ?? null,
        status: "queued",
        runnerId: null,
        branch: null,
        baseSha: null,
        headSha: null,
        feedback,
        summary: null,
        errorCode: null,
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
      },
    ]);
    setSelected(id);
    setApproval(undefined);
  }
  const events = isRunning
    ? fixtures.events.slice(0, visibleEvents)
    : run?.headSha
      ? fixtures.events
      : [];

  return (
    <div className="@container/workbench grid min-w-0 gap-4">
      <CommandBar projects={projects} onDispatch={(input) => queue(input)} />
      {!!runs.length && (
        <Tabs.Root value={selected} onValueChange={setSelected}>
          <Tabs.List aria-label={translate(i18n, "lab.history")}>
            {runs.map((item, index) => (
              <Tabs.Tab value={item.id} key={item.id}>
                {translate(i18n, "lab.runNumber")} {index + 1} ·{" "}
                {translate(i18n, `status.${item.status}`)}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {runs.map((item) => (
            <Tabs.Panel key={item.id} value={item.id} className="pt-4">
              <div className="grid items-start gap-4 @min-[61rem]/workbench:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <AgentTimeline
                  run={run}
                  events={events}
                  onCancel={({ runId }) =>
                    setRuns((current) =>
                      current.map((item) =>
                        item.id === runId
                          ? {
                              ...item,
                              status: item.status === "queued" ? "cancelled" : "cancelling",
                              finishedAt:
                                item.status === "queued" ? new Date().toISOString() : null,
                            }
                          : item,
                      ),
                    )
                  }
                  onRetry={() => {
                    if (run)
                      queue(
                        { executor: run.executor, model: run.model ?? undefined },
                        run.feedback,
                        run.parentRunId,
                      );
                  }}
                />
                <DiffReviewPane
                  run={run}
                  artifacts={run?.headSha ? artifacts : []}
                  onApprove={(input) => {
                    if (!run || run.headSha !== input.headSha)
                      throw { data: { code: "stale_head" } };
                    if (
                      artifacts.some((item) => item.kind === "diff" && item.truncated) &&
                      !input.confirmTruncated
                    )
                      throw { data: { code: "truncated_diff_unconfirmed" } };
                    setApproval(input);
                    setRuns((current) =>
                      current.map((item) =>
                        item.id === input.runId
                          ? { ...item, status: "merging", errorCode: null }
                          : item,
                      ),
                    );
                  }}
                  onReject={({ runId, feedback }) => {
                    if (!run) return;
                    setRuns((current) =>
                      current.map((item) =>
                        item.id === runId ? { ...item, status: "rejected", errorCode: null } : item,
                      ),
                    );
                    queue(
                      { executor: run.executor, model: run.model ?? undefined },
                      feedback,
                      runId,
                    );
                  }}
                />
              </div>
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      )}
      {!runs.length && (
        <div className="grid items-start gap-4 @min-[61rem]/workbench:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <AgentTimeline />
          <DiffReviewPane />
        </div>
      )}
      {approval && (
        <p role="status">
          <Badge tone="positive">
            {translate(i18n, "lab.mergeRequested")} <code>{approval.headSha.slice(0, 12)}</code>
            {approval.confirmTruncated && " · confirmTruncated: true"}
          </Badge>
        </p>
      )}
    </div>
  );
}

const review = fixtures.review;
const statusWithError = (errorCode: ErrorCode): Run => ({ ...review, errorCode });
export const AwaitingReview = () => <Workbench initial={[review]} />;
export const Running = () => (
  <Workbench
    initial={[
      {
        ...review,
        status: "running",
        headSha: null,
        summary: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
      },
    ]}
  />
);
export const TruncatedDiff = () => (
  <Workbench
    initial={[review]}
    artifacts={fixtures.artifacts.map((item) =>
      item.kind === "diff" ? { ...item, truncated: true } : item,
    )}
  />
);
export const MergeConflict = () => <Workbench initial={[statusWithError("merge_conflict")]} />;
export const DirtyCheckout = () => <Workbench initial={[statusWithError("checkout_dirty")]} />;
export const WrongBranch = () => <Workbench initial={[statusWithError("not_on_default_branch")]} />;
export const RunnerLost = () => (
  <Workbench initial={[{ ...statusWithError("runner_lost"), status: "failed", headSha: null }]} />
);
export const MultipleRounds = () => (
  <Workbench
    initial={[
      { ...review, id: fixtures.secondRunId, headSha: "c".repeat(40), status: "rejected" },
      {
        ...review,
        parentRunId: fixtures.secondRunId,
        feedback: "Explain what to verify in the release manifest.",
      },
    ]}
  />
);
export const NoChangesOrChecks = () => (
  <Workbench initial={[review]} artifacts={fixtures.emptyArtifacts} />
);
export const Empty = () => <Workbench />;
