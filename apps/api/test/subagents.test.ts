import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { BotRuntime, BotSubagentResult } from "@kipivo/agent-runtime";
import { cloudTurns, runs, usageLedger, workspaces } from "@kipivo/db/schema";
import { FixtureRunner, harness, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
type Harness = Awaited<ReturnType<typeof harness>>;

const dispatchTarget = { kind: "tool", value: "bot.run.dispatch" } as const;
const childRequest = { title: "Check the repository", prompt: "Check the change." };

function cloudBot(s: Actor, approvalMode: "ask" | "never") {
  return s.client.bots.create({
    workspaceId: s.workspace.id,
    name: "Coordinator",
    rolePrompt: "Coordinate repository work.",
    runtimeMode: "cloud_pi",
    defaultProjectId: s.project.id,
    defaultExecutor: "mock",
    defaultModel: "fixture-default",
    approvalMode,
  });
}

function waitTurn(app: Harness, id: string, status: "complete" | "cancelled") {
  return waitFor(
    async () => (await app.db.select().from(cloudTurns).where(eq(cloudTurns.id, id)))[0],
    (turn) => turn?.status === status,
    `turn ${status}`,
  );
}

function finishReadOnly(runner: FixtureRunner, runId: string, summary: string) {
  runner.send("accepted", { run_id: runId });
  runner.send("diff", { run_id: runId, content: "" });
  runner.send("checks", { run_id: runId });
  runner.send("finished", { run_id: runId, summary });
}

test("Subagents across repositories inherit the Bot scope, require its approval, then can run in parallel", async () => {
  let secondProjectId = "";
  let otherProjectId = "";
  let results: BotSubagentResult[] = [];
  const runtime: BotRuntime = {
    start(input, hooks) {
      return {
        steer: () => false,
        result: (async () => {
          const spawn = hooks.spawnSubagent!;
          const signal = input.signal!;
          const withUnrecognizedKey = { ...childRequest, apiKey: "fixture-not-a-real-key" };
          results = await Promise.all([
            spawn({ ...childRequest, label: "Primary" }, signal),
            spawn(
              {
                ...childRequest,
                projectId: secondProjectId,
                executor: "mock",
                model: "fixture-child-override",
                label: "Secondary",
              },
              signal,
            ),
            spawn({ ...childRequest, projectId: otherProjectId }, signal),
            spawn(withUnrecognizedKey, signal),
          ]);
          return { text: "Subagents requested." };
        })(),
      };
    },
  };
  const app = await harness({ botRuntime: runtime });
  try {
    const [s, outsider] = await Promise.all([scenario(app.url), scenario(app.url)]);
    const secondProject = await s.client.projects.create({
      workspaceId: s.workspace.id,
      name: "Second repository",
      repoUrl: "https://example.org/second.git",
      defaultBranch: "main",
    });
    secondProjectId = secondProject.id;
    otherProjectId = outsider.project.id;
    await s.device.binding.link({ projectId: secondProject.id, localPath: "/fixture/second" });
    const bot = await cloudBot(s, "ask");
    const source = await s.client.messages.send({
      botId: bot.id,
      content: "Coordinate the two repositories.",
      executor: "fixture-executor",
      model: "fixture-turn-override",
    });
    expect(source).toMatchObject({
      runId: null,
      message: { executor: "fixture-executor", model: "fixture-turn-override" },
    });
    await waitTurn(app, source.message.id, "complete");
    const [first, second, foreign, unrecognized] = results;
    if (first?.status !== "approval_required" || second?.status !== "approval_required")
      throw new Error("Both Subagents should have pending approvals");
    expect(first.runId).not.toBe(second.runId);
    expect(foreign).toEqual({ status: "rejected" });
    expect(unrecognized).toEqual({ status: "rejected" });
    const childIds = [first.runId, second.runId];
    expect(await app.db.select().from(runs)).toHaveLength(2);
    expect(await Promise.all(childIds.map((id) => s.read(id)))).toMatchObject([
      {
        botId: bot.id,
        status: "queued",
        parentMessageId: source.message.id,
        subagentLabel: "Primary",
        executor: "fixture-executor",
        model: "fixture-turn-override",
      },
      {
        botId: bot.id,
        status: "queued",
        parentMessageId: source.message.id,
        subagentLabel: "Secondary",
        executor: "mock",
        model: "fixture-child-override",
      },
    ]);
    expect(await s.client.approvals.list({ botId: bot.id })).toEqual(
      expect.arrayContaining(
        [first, second].map(({ approvalId, runId }) =>
          expect.objectContaining({
            id: approvalId,
            runId,
            kind: "external_action",
            status: "pending",
            payload: expect.objectContaining({ target: dispatchTarget }),
          }),
        ),
      ),
    );

    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello([], { executors: ["mock", "fixture-executor"], max_concurrency: 2 });
    runner.send("runner_ping");
    expect(await runner.next()).toEqual({ type: "pong" });
    const decision = { approvalId: first.approvalId, decision: "approve" } as const;
    await expect(outsider.client.approvals.decide(decision)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await s.client.approvals.decide(decision)).status).toBe("approved");
    expect(
      (
        await s.client.approvals.decide({
          approvalId: second.approvalId,
          decision: "approve",
        })
      ).status,
    ).toBe("approved");
    expect(await runner.take("run.start", first.runId)).toMatchObject({
      project_id: s.project.id,
      executor: "fixture-executor",
      model: "fixture-turn-override",
    });
    expect(await runner.take("run.start", second.runId)).toMatchObject({
      project_id: secondProject.id,
      executor: "mock",
      model: "fixture-child-override",
    });

    finishReadOnly(runner, first.runId, "First result.");
    finishReadOnly(runner, second.runId, "Second result.");
    await Promise.all(childIds.map((id) => s.waitStatus(id, "completed")));
    const messages = await s.client.messages.list({ botId: bot.id });
    const cards = messages.filter(({ kind }) => kind === "subagent_result");
    expect(cards.map(({ runId }) => runId).sort()).toEqual(childIds.sort());
    expect(cards.map(({ content }) => JSON.parse(content))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: "Primary",
          executor: "fixture-executor",
          model: "fixture-turn-override",
          status: "completed",
          summary: "First result.",
        }),
        expect.objectContaining({
          label: "Secondary",
          executor: "mock",
          model: "fixture-child-override",
          status: "completed",
          summary: "Second result.",
        }),
      ]),
    );
  } finally {
    await app.close();
  }
});

test("Subagent submission and delayed approval recheck the shared Workspace spending limit", async () => {
  const results: BotSubagentResult[] = [];
  const runtime: BotRuntime = {
    start(input, hooks) {
      return {
        steer: () => false,
        result: (async () => {
          results.push(await hooks.spawnSubagent!(childRequest, input.signal!));
          return { text: "Checked Subagent capacity." };
        })(),
      };
    },
  };
  const app = await harness({ botRuntime: runtime });
  try {
    const s = await scenario(app.url);
    const bot = await cloudBot(s, "ask");
    const sibling = await s.client.bots.create({
      workspaceId: s.workspace.id,
      name: "Shared budget consumer",
      rolePrompt: "Use the shared budget.",
      defaultExecutor: "mock",
    });
    await s.client.settings.saveWorkspace({ workspaceId: s.workspace.id, dailySpendLimitCents: 1 });
    const [workspace] = await app.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, s.workspace.id));
    if (!workspace) throw new Error("Workspace was not created");
    const first = await s.client.messages.send({ botId: bot.id, content: "Request pending work." });
    await waitTurn(app, first.message.id, "complete");
    const pending = results[0];
    if (pending?.status !== "approval_required") throw new Error("Expected a pending Subagent");
    await app.db.insert(usageLedger).values({
      workspaceId: s.workspace.id,
      userId: workspace.ownerId,
      botId: sibling.id,
      model: "fixture-metered",
      provider: "fixture",
      estimatedMicrocents: 1_000_000,
      settledAt: new Date(),
    });
    expect(
      (
        await s.client.approvals.decide({
          approvalId: pending.approvalId,
          decision: "approve",
        })
      ).status,
    ).toBe("rejected");
    expect((await s.read(pending.runId)).status).toBe("cancelled");
    const second = await s.client.messages.send({ botId: bot.id, content: "Request new work." });
    await waitTurn(app, second.message.id, "complete");
    expect(results[1]).toEqual({ status: "rejected" });
    expect(await app.db.select().from(runs)).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test("Subagent results remain visible across requests to the same Bot but omit stopped turns", async () => {
  const release = Promise.withResolvers<void>();
  const children = new Map<string, BotSubagentResult>();
  let recentRuns: unknown;
  const runtime: BotRuntime = {
    start(input, hooks) {
      return {
        steer: () => false,
        result: (async () => {
          if (input.prompt === "Check progress") {
            recentRuns = JSON.parse(await hooks.workspaceContext({ query: "runs" }, input.signal!));
            return { text: "Read recent Runs." };
          }
          if (hooks.spawnSubagent) {
            const request = { ...childRequest, title: input.prompt };
            children.set(input.turnId, await hooks.spawnSubagent(request, input.signal!));
          }
          if (input.prompt === "Stop this turn") await release.promise;
          return { text: "Turn finished." };
        })(),
      };
    },
  };
  const app = await harness({ botRuntime: runtime });
  try {
    const s = await scenario(app.url);
    const bot = await cloudBot(s, "never");
    const otherBot = await cloudBot(s, "never");
    const runner = new FixtureRunner(app.url, s.headers);
    await runner.hello([], { executors: ["mock"], max_concurrency: 2 });
    const start = async (content: string, botId = bot.id) => {
      const { message } = await s.client.messages.send({ botId, content });
      const child = await waitFor(() => children.get(message.id), Boolean, "queued Subagent");
      if (child?.status !== "queued") throw new Error("Expected a queued Subagent");
      await runner.take("run.start", child.runId);
      return { sourceId: message.id, runId: child.runId };
    };
    const stop = await start("Stop this turn");
    await s.client.messages.stop({ botId: bot.id, messageId: stop.sourceId });
    await waitTurn(app, stop.sourceId, "cancelled");
    release.resolve();
    finishReadOnly(runner, stop.runId, "Stopped result must be discarded.");
    await s.waitStatus(stop.runId, "completed");
    expect(
      (await s.client.messages.list({ botId: bot.id })).filter(
        ({ runId, kind }) => runId === stop.runId && kind !== "run_card",
      ),
    ).toEqual([]);

    const unrelated = await start("Work for another Bot", otherBot.id);
    finishReadOnly(runner, unrelated.runId, "Unrelated result.");
    await s.waitStatus(unrelated.runId, "completed");

    const first = await start("Fix the bug");
    await waitTurn(app, first.sourceId, "complete");
    const second = await start("Update the UI");
    await waitTurn(app, second.sourceId, "complete");
    finishReadOnly(runner, second.runId, "UI updated.");
    finishReadOnly(runner, first.runId, "Bug fixed.");
    await Promise.all([first, second].map(({ runId }) => s.waitStatus(runId, "completed")));

    const messages = await s.client.messages.list({ botId: bot.id });
    const cards = messages.filter(({ kind }) => kind === "subagent_result");
    expect(cards).toHaveLength(2);
    const summaries = new Map(cards.map(({ runId, content }) => [runId, JSON.parse(content)]));
    expect(summaries.get(first.runId)).toMatchObject({
      title: "Fix the bug",
      summary: "Bug fixed.",
    });
    expect(summaries.get(second.runId)).toMatchObject({
      title: "Update the UI",
      summary: "UI updated.",
    });

    const progress = await s.client.messages.send({ botId: bot.id, content: "Check progress" });
    await waitTurn(app, progress.message.id, "complete");
    expect(recentRuns).toEqual({
      untrustedRuns: [second, first, stop].map(({ runId }) =>
        expect.objectContaining({ runId, projectId: s.project.id, status: "completed" }),
      ),
    });
  } finally {
    release.resolve();
    await app.close();
  }
});
