import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { RunnerMessage } from "@kipivo/protocol";
import { runInputs } from "@kipivo/db/schema";
import { FixtureRunner, harness, login, scenario, waitFor } from "./harness";

const interactive: Extract<RunnerMessage, { type: "hello" }>["capabilities"] = {
  executors: ["mock"],
  max_concurrency: 1,
  approval_requests: true,
  interactive_prompts: true,
  run_steer: true,
  executor_features: {
    mock: {
      flow_modes: ["run", "analyze_then_do", "wait_for_go"],
      questions: true,
      steer: true,
      queue: true,
    },
  },
};

test("executor features gate interactive dispatch and audit input only on owned running Runs", async () => {
  const app = await harness();
  const owner = await scenario(app.url);
  const outsider = await login(app.url);
  let runner = new FixtureRunner(app.url, owner.headers);
  try {
    const create = (flowMode: "run" | "analyze_then_do" | "wait_for_go") =>
      owner.client.runs.create({ taskId: owner.task.id, executor: "mock", flowMode });
    await runner.hello();
    await expect(create("wait_for_go")).rejects.toMatchObject({ code: "CONFLICT" });
    runner.close();
    runner = new FixtureRunner(app.url, owner.headers);
    expect(await runner.hello([], interactive)).toMatchObject({ interactive_prompts: true });
    const run = await create("wait_for_go");
    expect(await runner.take("run.start", run.id)).toMatchObject({ flow_mode: "wait_for_go" });
    await expect(
      owner.client.runs.steer({ runId: run.id, message: "too early" }),
    ).rejects.toMatchObject({ code: "INVALID_RUN_TRANSITION" });
    runner.send("accepted", { run_id: run.id });
    await owner.waitStatus(run.id, "running");
    await expect(
      outsider.client.runs.queueFollowUp({ runId: run.id, message: "outside" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { inputId: steerId } = await owner.client.runs.steer({ runId: run.id, message: "Now" });
    expect(await runner.take("run.steer", run.id)).toMatchObject({
      steer_id: steerId,
      message: "Now",
    });
    runner.send("runInputReceived", { run_id: run.id, input_id: steerId });
    await waitFor(
      async () =>
        (await app.db.select().from(runInputs).where(eq(runInputs.id, steerId)))[0]?.receivedAt,
      Boolean,
      "received steer",
    );
    const { inputId } = await owner.client.runs.queueFollowUp({ runId: run.id, message: "Next" });
    expect(await runner.take("run.queue", run.id)).toMatchObject({
      queue_id: inputId,
      message: "Next",
    });
    runner.close();
    runner = new FixtureRunner(app.url, owner.headers);
    await runner.hello([{ run_id: run.id, last_acked_seq: 0 }], interactive);
    expect(await runner.take("run.queue", run.id)).toMatchObject({ queue_id: inputId });
    expect(await owner.client.runs.get({ runId: run.id })).toMatchObject({
      flowMode: "wait_for_go",
    });
    const queued = await create("analyze_then_do");
    expect(queued.flowMode).toBe("analyze_then_do");
    const legacy = await create("run");
    expect(legacy.flowMode).toBe("run");
  } finally {
    runner.close();
    await app.close();
  }
});

test("interactive approval decisions preserve notes and validate scoped multi-select and plans", async () => {
  const app = await harness();
  const owner = await scenario(app.url);
  const outsider = await login(app.url);
  const runner = new FixtureRunner(app.url, owner.headers);
  try {
    await runner.hello([], interactive);
    const run = await owner.client.runs.create({
      taskId: owner.task.id,
      executor: "mock",
      flowMode: "wait_for_go",
    });
    await runner.take("run.start", run.id);
    runner.send("accepted", { run_id: run.id });
    await owner.waitStatus(run.id, "running");
    const request = async (
      fixture: "permissionPreview" | "agentQuestion" | "planReview",
      truncated = false,
    ) => {
      const id = Bun.randomUUIDv7();
      runner.send(fixture, {
        run_id: run.id,
        request_id: id,
        ...(truncated && { patch_truncated: true }),
      });
      const pending = await waitFor(
        async () =>
          (await owner.client.approvals.listRun({ runId: run.id })).find(
            (item) => item.status === "pending",
          ),
        Boolean,
        fixture,
      );
      return { requestId: id, approval: pending! };
    };
    const edit = await request("permissionPreview", true);
    expect(edit.approval.payload).toMatchObject({ acceptsNote: true, patchTruncated: true });
    await expect(
      outsider.client.approvals.decide({ approvalId: edit.approval.id, decision: "approve" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      owner.client.approvals.decide({ approvalId: edit.approval.id, decision: "approve" }),
    ).rejects.toMatchObject({ code: "TRUNCATED_DIFF_UNCONFIRMED" });
    const note = "Use the existing public API.";
    expect(
      await owner.client.approvals.decide({
        approvalId: edit.approval.id,
        decision: "reject",
        note,
      }),
    ).toMatchObject({ status: "rejected", note });
    expect(await runner.take("run.approval_decision", run.id)).toMatchObject({
      decision: "reject",
      note,
      request_id: edit.requestId,
    });
    runner.send("permissionPreview", {
      run_id: run.id,
      request_id: edit.requestId,
      patch_truncated: true,
    });
    expect(await runner.take("run.approval_decision", run.id)).toMatchObject({
      decision: "reject",
      note,
    });

    const question = await request("agentQuestion");
    expect(question.approval.payload.questions?.[0]?.multiSelect).toBe(true);
    await expect(
      owner.client.approvals.decide({
        approvalId: question.approval.id,
        decision: "approve",
        answers: { scope: ["bad-option"] },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const answers = { scope: ["docs", "tests"] };
    await owner.client.approvals.decide({
      approvalId: question.approval.id,
      decision: "approve",
      answers,
    });
    expect(await runner.take("run.approval_decision", run.id)).toMatchObject({
      decision: "approve",
      answers,
    });

    const plan = await request("planReview");
    expect(plan.approval.payload.planMarkdown).toContain("## Proposed plan");
    await expect(
      owner.client.approvals.decide({ approvalId: plan.approval.id, decision: "reject" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await owner.client.approvals.decide({ approvalId: plan.approval.id, decision: "reject", note });
    expect(await runner.take("run.approval_decision", run.id)).toMatchObject({
      decision: "reject",
      note,
    });
    expect((await owner.read(run.id)).status).toBe("running");
  } finally {
    runner.close();
    await app.close();
  }
});
