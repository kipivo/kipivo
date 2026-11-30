import { expect, test } from "bun:test";
import { parseChecks } from "@kipivo/protocol";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { FixtureRunner, harness, login, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
const headSha = fixtures.finished.message.head_sha;
const baseSha = fixtures.accepted.message.base_sha;
const checkpointCapabilities = {
  executors: ["mock"],
  max_concurrency: 1,
  cleanup_push: true,
  checkpoints: true,
} satisfies NonNullable<Parameters<FixtureRunner["hello"]>[1]>;

async function start(runner: FixtureRunner, actor: Actor, runId: string) {
  await runner.take("run.start", runId);
  runner.send("accepted", { run_id: runId, branch: `kipivo/${runId}` });
  await actor.waitStatus(runId, "running");
}

function createBot(actor: Actor) {
  return actor.client.bots.create({
    workspaceId: actor.workspace.id,
    name: "Local delivery bot",
    rolePrompt: "Run the requested task.",
    defaultProjectId: actor.project.id,
    defaultExecutor: "mock",
    approvalMode: "ask",
  });
}

test("a blank, complete diff finalizes only after checks persist and supports a follow-up", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const bot = await createBot(actor);
    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello();
    const { runId } = await actor.client.messages.send({
      botId: bot.id,
      content: "Report the findings",
    });
    if (!runId) throw new Error("Bot run was not created");
    await start(runner, actor, runId);

    runner.send("diff", { run_id: runId, content: " \n\t" });
    runner.send("finished", { run_id: runId, head_sha: baseSha, summary: "Findings" });
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    expect(await actor.read(runId)).toMatchObject({ status: "running" });

    const failedCheck = { name: "test", status: "failed", exitCode: 1 } as const;
    runner.send("checks", { run_id: runId, content: JSON.stringify([failedCheck]) });
    runner.send("finished", { run_id: runId, head_sha: baseSha, summary: "Findings" });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: runId });
    const completed = await actor.read(runId);
    expect(completed).toMatchObject({
      status: "completed",
      deliveryMode: "squash",
      headSha: baseSha,
      branch: `kipivo/${runId}`,
      summary: "Findings",
    });
    expect(completed.finishedAt).not.toBeNull();
    const artifacts = await actor.client.runs.listArtifacts({ runId });
    expect(parseChecks(artifacts.find(({ kind }) => kind === "checks")!.content)).toEqual([
      failedCheck,
    ]);
    expect(await actor.client.approvals.list({ botId: bot.id })).toEqual([]);
    const activity = await actor.client.bots.activity({ workspaceId: actor.workspace.id });
    expect(activity.approvals).toEqual([]);
    await expect(
      actor.client.runs.approve({ runId, headSha: baseSha, deliveryMode: "keep_branch" }),
    ).rejects.toMatchObject({ code: "INVALID_RUN_TRANSITION" });

    const feedback = "Explain the failing check.";
    const next = await actor.client.runs.followUp({ runId, feedback });
    expect(next).toMatchObject({
      taskId: completed.taskId,
      botId: bot.id,
      parentRunId: runId,
      feedback,
      status: "queued",
    });
    expect(await runner.take("run.start", next.id)).toMatchObject({
      parent_head_sha: baseSha,
      feedback,
    });
    expect(await actor.read(runId)).toEqual(completed);
  } finally {
    await app.close();
  }
});

test("an empty truncated diff requires review and keep_branch validates the reviewed head", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello();
    const { id: runId } = await actor.create();
    await start(runner, actor, runId);
    runner.send("diff", { run_id: runId, content: "", truncated: true });
    runner.send("checks", { run_id: runId });
    runner.send("finished", { run_id: runId });
    await actor.waitStatus(runId, "awaiting_review");

    const input = { runId, headSha, deliveryMode: "keep_branch" } as const;
    await expect(
      actor.client.runs.approve({ ...input, headSha: baseSha, confirmTruncated: true }),
    ).rejects.toMatchObject({ code: "STALE_HEAD" });
    await expect(actor.client.runs.approve(input)).rejects.toMatchObject({
      code: "TRUNCATED_DIFF_UNCONFIRMED",
    });
    expect(await actor.read(runId)).toMatchObject({ status: "awaiting_review" });
    expect(await actor.client.runs.approve({ ...input, confirmTruncated: true })).toMatchObject({
      status: "completed",
      deliveryMode: "keep_branch",
      branch: `kipivo/${runId}`,
      headSha,
      mergedSha: null,
    });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: runId });
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
  } finally {
    await app.close();
  }
});

test("keeping a Bot's changed branch records approval and restores only after active runs finish", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const bot = await createBot(actor);
    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello([], checkpointCapabilities);

    const { runId } = await actor.client.messages.send({
      botId: bot.id,
      content: "Update the example",
    });
    if (!runId) throw new Error("Bot run was not created");
    await start(runner, actor, runId);
    runner.send("diff", { run_id: runId });
    runner.send("checks", { run_id: runId });
    runner.send("successfulCheckpoint", {
      run_id: runId,
      head_sha: headSha,
      checkpoint_sha: headSha,
    });
    await actor.waitStatus(runId, "awaiting_review");

    const [approval] = await actor.client.approvals.list({ botId: bot.id });
    if (!approval) throw new Error("Merge approval was not created");
    expect(approval).toMatchObject({ status: "pending", kind: "merge_diff", runId });
    expect(
      await actor.client.approvals.decide({
        approvalId: approval.id,
        decision: "approve",
        deliveryMode: "keep_branch",
      }),
    ).toMatchObject({ status: "approved" });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: runId });
    expect(await actor.read(runId)).toMatchObject({
      status: "completed",
      deliveryMode: "keep_branch",
      mergedSha: null,
      checkpointSha: headSha,
    });

    const other = await login(app.url);
    await expect(other.client.runs.restoreCheckpoint({ runId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    const active = await actor.create();
    await runner.take("run.start", active.id);
    const restore = () => actor.client.runs.restoreCheckpoint({ runId });
    await expect(restore()).rejects.toMatchObject({ code: "CHECKPOINT_FAILED" });
    runner.send("accepted", { run_id: active.id });
    await actor.waitStatus(active.id, "running");
    await expect(restore()).rejects.toMatchObject({ code: "CHECKPOINT_FAILED" });
    runner.send("diff", { run_id: active.id });
    runner.send("checks", { run_id: active.id });
    runner.send("finished", { run_id: active.id });
    await actor.waitStatus(active.id, "awaiting_review");
    await actor.client.runs.approve({ runId: active.id, headSha });
    await runner.take("run.merge", active.id);
    await expect(restore()).rejects.toMatchObject({ code: "CHECKPOINT_FAILED" });
    runner.send("merged", { run_id: active.id });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: active.id });

    expect(await restore()).toMatchObject({ checkpointRestoreStatus: "pending" });
    expect(await runner.next()).toEqual({
      type: "run.restore_checkpoint",
      run_id: runId,
      target_sha: headSha,
    });
    expect(await restore()).toMatchObject({ checkpointRestoreStatus: "pending" });
    const branch = `kipivo/restore/${runId}-${headSha.slice(0, 12)}`;
    const result = { run_id: runId, restored_sha: headSha, branch };
    runner.send("checkpointRestored", { ...result, restored_sha: baseSha });
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    expect(await actor.read(runId)).toMatchObject({ checkpointRestoreStatus: "pending" });
    runner.send("checkpointRestored", result);
    runner.send("checkpointRestored", result);
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    expect(
      await waitFor(
        () => actor.read(runId),
        (run) => run.checkpointRestoreStatus === "restored",
        "checkpoint restored",
      ),
    ).toMatchObject({ status: "completed", checkpointRestoreBranch: branch });
    const messages = await actor.client.messages.list({ botId: bot.id });
    expect(messages.filter(({ kind }) => kind === "checkpoint_restore")).toMatchObject([
      { runId, role: "system", content: JSON.stringify({ branch, sha: headSha }) },
    ]);

    const feedback = "Add a note to this branch.";
    const next = await actor.client.runs.followUp({ runId, feedback });
    expect(next).toMatchObject({ parentRunId: runId, feedback, status: "queued" });
    expect(await runner.take("run.start", next.id)).toMatchObject({
      parent_head_sha: headSha,
      feedback,
    });
  } finally {
    await app.close();
  }
});

test("checkpoint restoration is gated by the current Runner capability and can be retried after failure", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const runner = new FixtureRunner(app.url, actor.headers);
    await runner.hello([], checkpointCapabilities);

    const { id: runId } = await actor.create();
    await start(runner, actor, runId);
    runner.send("diff", { run_id: runId });
    runner.send("checks", { run_id: runId });
    runner.send("successfulCheckpoint", {
      run_id: runId,
      head_sha: headSha,
      checkpoint_sha: headSha,
    });
    await actor.waitStatus(runId, "awaiting_review");
    await actor.client.runs.approve({ runId, headSha, deliveryMode: "keep_branch" });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: runId });

    const reconnect = [{ run_id: runId, last_acked_seq: 0 }];
    const legacy = new FixtureRunner(app.url, actor.headers);
    const welcome = await legacy.hello(reconnect);
    expect(welcome.cleanup_run_ids).toContain(runId);
    const restore = () => actor.client.runs.restoreCheckpoint({ runId });
    await expect(restore()).rejects.toMatchObject({ code: "CHECKPOINT_FAILED" });
    legacy.send("runner_ping");
    expect(await legacy.next()).toEqual({ type: "pong" });

    const replacement = new FixtureRunner(app.url, actor.headers);
    await replacement.hello(reconnect, checkpointCapabilities);
    expect(await restore()).toMatchObject({ checkpointRestoreStatus: "pending" });
    expect(await replacement.take("run.restore_checkpoint", runId)).toMatchObject({
      target_sha: headSha,
    });
    replacement.send("checkpointFailed", { run_id: runId });
    replacement.send("runner_ping");
    expect(await replacement.next()).toEqual({ type: "pong" });
    expect(await actor.read(runId)).toMatchObject({
      status: "completed",
      checkpointRestoreStatus: "failed",
      checkpointRestoreError: "checkpoint_invalid",
    });
    expect(await restore()).toMatchObject({
      checkpointRestoreStatus: "pending",
      checkpointRestoreError: null,
    });
    expect(await replacement.take("run.restore_checkpoint", runId)).toMatchObject({
      target_sha: headSha,
    });
  } finally {
    await app.close();
  }
});
