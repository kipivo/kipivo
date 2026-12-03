import { expect, test } from "bun:test";
import { capabilities } from "@kipivo/protocol";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { eq } from "drizzle-orm";
import { workspaces } from "@kipivo/db/schema";
import { FixtureRunner, harness, login, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
const headSha = fixtures.finished.message.head_sha;
const advanced = capabilities.parse(fixtures.mergeStrategyHello.message.capabilities);
const inlineComments = [
  {
    filePath: "src/handlers.ts",
    lineStart: 6,
    lineEnd: 8,
    side: "new" as const,
    body: "Check ownership.",
  },
  {
    filePath: "src/handlers.ts",
    lineStart: 11,
    lineEnd: 11,
    side: "old" as const,
    body: "Keep the audit event.",
  },
];

async function finish(runner: FixtureRunner, runId: string, content?: string) {
  const start = await runner.take("run.start", runId);
  runner.send("accepted", { run_id: runId });
  runner.send("diff", { run_id: runId, ...(content !== undefined && { content }) });
  runner.send("checks", { run_id: runId });
  runner.send("finished", { run_id: runId });
  return start;
}

async function botRun(s: Actor, approvalMode: "ask" | "never") {
  const bot = await s.client.bots.create({
    workspaceId: s.workspace.id,
    name: "Reviewer",
    rolePrompt: "Apply the requested changes.",
    defaultProjectId: s.project.id,
    defaultExecutor: "mock",
    approvalMode,
  });
  const { runId } = await s.client.messages.send({ botId: bot.id, content: "Fix the check." });
  if (!runId) throw new Error("Bot run was not queued");
  return { bot, runId };
}

async function pendingApproval(s: Actor, botId: string, runId: string) {
  return (await waitFor(
    async () =>
      (await s.client.approvals.list({ botId })).find(
        (item) => item.runId === runId && item.status === "pending",
      ),
    Boolean,
    "pending merge approval",
  ))!;
}

test("project merge strategies are owned, negotiated, and remain fixed once approved", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const other = await login(app.url);
    const legacy = new FixtureRunner(app.url, s.headers);
    await legacy.hello();
    const update = (mergeStrategy: "squash" | "rebase" | "merge") =>
      s.client.projects.update({ projectId: s.project.id, mergeStrategy });
    expect(s.project.mergeStrategy).toBe("squash");
    await expect(
      other.client.projects.update({
        projectId: s.project.id,
        mergeStrategy: "merge",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await update("rebase")).mergeStrategy).toBe("rebase");
    const run = await s.create();
    await finish(legacy, run.id);
    await s.waitStatus(run.id, "awaiting_review");
    await expect(s.client.runs.approve({ runId: run.id, headSha })).rejects.toMatchObject({
      code: "MERGE_STRATEGY_UNSUPPORTED",
    });
    expect((await s.read(run.id)).status).toBe("awaiting_review");
    legacy.close();
    await s.online(false);

    const modern = new FixtureRunner(app.url, s.headers);
    await modern.hello([], advanced);
    modern.close();
    await s.online(false);
    await s.client.runs.approve({ runId: run.id, headSha });
    await update("merge");
    const reconnected = new FixtureRunner(app.url, s.headers);
    await reconnected.hello([], advanced);
    expect(await reconnected.take("run.merge", run.id)).toEqual({
      type: "run.merge",
      run_id: run.id,
      head_sha: headSha,
      strategy: "rebase",
    });
    reconnected.send("merged", { run_id: run.id });
    await s.waitStatus(run.id, "merged");

    const downgrade = await s.create();
    await finish(reconnected, downgrade.id);
    await s.waitStatus(downgrade.id, "awaiting_review");
    reconnected.close();
    await s.online(false);
    await s.client.runs.approve({ runId: downgrade.id, headSha });
    const old = new FixtureRunner(app.url, s.headers);
    await old.hello();
    const reopened = await s.waitStatus(downgrade.id, "awaiting_review");
    expect(reopened.errorCode).toBe("merge_strategy_unsupported");
    old.send("runner_ping");
    expect(await old.next()).toEqual({ type: "pong" });
  } finally {
    await app.close();
  }
});

test("inline rejection comments are atomic, workspace-scoped, and delivered with the follow-up", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const other = await login(app.url);
    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello();
    const run = await s.create();
    await finish(runner, run.id);
    await s.waitStatus(run.id, "awaiting_review");

    await expect(
      s.client.runs.reject({
        runId: run.id,
        feedback: "f".repeat(32_000),
        inlineComments,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await s.client.runs.listReviewComments({ runId: run.id })).toEqual([]);
    expect((await s.read(run.id)).status).toBe("awaiting_review");

    const followup = await s.client.runs.reject({
      runId: run.id,
      feedback: "Address both comments.",
      inlineComments,
    });
    const feedback =
      "Address both comments.\n\nsrc/handlers.ts:6-8 (new)\nCheck ownership.\n\nsrc/handlers.ts:11-11 (old)\nKeep the audit event.";
    expect(followup).toMatchObject({ taskId: run.taskId, parentRunId: run.id, feedback });
    expect(await runner.take("run.start", followup.id)).toMatchObject({
      parent_head_sha: headSha,
      feedback,
    });
    expect((await s.read(run.id)).status).toBe("rejected");
    const comments = await s.client.runs.listReviewComments({ runId: run.id });
    const [workspace] = await app.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, s.workspace.id));
    expect(comments).toEqual(
      inlineComments.map((comment) =>
        expect.objectContaining({
          ...comment,
          runId: run.id,
          authorUserId: workspace?.ownerId,
        }),
      ),
    );
    await expect(other.client.runs.listReviewComments({ runId: run.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  } finally {
    await app.close();
  }
});

test("Bot approval can reject with inline comments and no overall feedback", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello();
    const { bot, runId } = await botRun(s, "ask");
    await finish(runner, runId);
    const approval = await pendingApproval(s, bot.id, runId);
    const result = await s.client.approvals.decide({
      approvalId: approval.id,
      decision: "reject",
      inlineComments: [inlineComments[0]!],
    });
    expect(result.status).toBe("rejected");
    expect(await runner.take("run.start")).toMatchObject({
      parent_head_sha: headSha,
      feedback: "src/handlers.ts:6-8 (new)\nCheck ownership.",
    });
    expect(await s.client.runs.listReviewComments({ runId })).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test("AI conflict resolution uses the current default branch and waits for human review even with no diff", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const other = await login(app.url);
    const { bot, runId } = await botRun(s, "never");
    await expect(s.client.runs.resolveConflict({ runId })).rejects.toMatchObject({
      code: "INVALID_RUN_TRANSITION",
    });
    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello();
    await finish(runner, runId);
    await runner.take("run.merge", runId);
    runner.send("conflict", { run_id: runId, error_code: "merge_conflict" });
    expect((await s.waitStatus(runId, "awaiting_review")).errorCode).toBe("merge_conflict");
    await expect(other.client.runs.resolveConflict({ runId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const child = await s.client.runs.resolveConflict({ runId });
    expect(child).toMatchObject({
      parentRunId: runId,
      taskId: (await s.read(runId)).taskId,
      status: "queued",
    });
    expect((await s.client.runs.resolveConflict({ runId })).id).toBe(child.id);
    const start = await finish(runner, child.id, "");
    expect(start.base_ref).toBe(s.project.defaultBranch ?? undefined);
    expect(start.parent_head_sha).toBeUndefined();
    expect(start.feedback).toContain(headSha);
    expect(start.feedback).toContain("human review");
    expect((await s.waitStatus(child.id, "awaiting_review")).runnerId).toBe(
      s.registration.runnerId,
    );
    const approval = await pendingApproval(s, bot.id, child.id);
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    await s.client.approvalRules.upsert({
      workspaceId: s.workspace.id,
      target: { kind: "tool", value: "git.merge" },
      effect: "block",
    });
    expect(
      (await s.client.approvals.decide({ approvalId: approval.id, decision: "approve" })).status,
    ).toBe("rejected");
    expect((await s.read(child.id)).status).toBe("rejected");
  } finally {
    await app.close();
  }
});
