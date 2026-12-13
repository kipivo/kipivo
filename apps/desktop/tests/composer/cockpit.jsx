import { useRunCommands } from "../../src/features/cockpit/use-run-commands";
import { useRunReview } from "../../src/features/cockpit/use-run-review";

const run = { id: "run1", version: 7, status: "running", harnessState: "running" };
const runs = [run];
const approval = {
  workspaceId: "ws1",
  id: "approval",
  version: 3,
  digest: "approval-digest",
  expiresAt: "2100-01-01T00:00:00Z",
};
const noop = () => {};
const client = {
  rpc: {
    reviews: { list: async () => [] },
    runs: {
      diff: async () => ({
        runId: run.id,
        source: "git",
        diff: "",
        digest: "review-digest",
        expectedHeadSha: "head",
      }),
    },
  },
  async sendCommand(command) {
    window.reqs.push(command);
    return { ok: true, data: { directiveReceived: true } };
  },
};

export function CockpitFixture() {
  const context = {
    client,
    connected: true,
    activeWorkspaceId: "ws1",
    activeRunId: run.id,
    appendRunMessage: noop,
    setStatusBanner: noop,
    syncWorkspaceState: async () => {},
  };
  const commands = useRunCommands({
    ...context,
    activeRun: run,
    selected: "ws1",
    syncWorkspace: { current: "ws1" },
    models: [],
    modelSelectionMode: "auto",
    setActiveRunId: noop,
  });
  const review = useRunReview({ ...context, runs });
  return (
    <>
      <textarea value={commands.steerInput} onChange={(e) => commands.editSteer(e.target.value)} />
      <button
        disabled={!commands.steerEnabled || commands.steerPending}
        onClick={() => commands.handleLiveSteer("queue")}
      >
        Steer
      </button>
      <button onClick={() => commands.handleApprovalRespond(approval, "allow")}>Approve</button>
      <button disabled={!review.review} onClick={() => review.reviewAction()}>
        Check
      </button>
      <button disabled={!review.review} onClick={() => review.reviewAction("squash")}>
        Merge
      </button>
    </>
  );
}
