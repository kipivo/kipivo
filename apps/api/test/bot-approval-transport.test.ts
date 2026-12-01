import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { dispatchBotMessage } from "../src/bots/bots";
import { approvals } from "@kipivo/db/schema";
import { FixtureRunner, harness, rpc, scenario, waitFor } from "./harness";

const capabilities = { executors: ["mock"], max_concurrency: 2, approval_requests: true } as const;
const hello = (runner: FixtureRunner, resume: string[] = []) =>
  runner.hello(
    resume.map((id) => ({ run_id: id, last_acked_seq: 0 })),
    {
      ...capabilities,
      executors: [...capabilities.executors],
    },
  );

async function accept(runner: FixtureRunner, runId: string) {
  await runner.take("run.start", runId);
  runner.send("accepted", { run_id: runId });
}

function request(runId: string, value = "git status") {
  return {
    run_id: runId,
    request_id: Bun.randomUUIDv7(),
    target: { kind: "command" as const, value },
  };
}

async function provision(url: URL) {
  const s = await scenario(url);
  const bot = await s.client.bots.create({
    workspaceId: s.workspace.id,
    name: "Bot",
    rolePrompt: "Work in the test repository.",
    defaultExecutor: "mock",
    defaultProjectId: s.project.id,
  });
  const send = async () =>
    (await s.client.messages.send({ botId: bot.id, content: "Run safely" })).runId!;
  const list = () => s.client.approvals.list({ botId: bot.id });
  const pending = (runId: string) =>
    waitFor(
      async () => (await list()).find((a) => a.runId === runId && a.status === "pending"),
      Boolean,
      "pending permission",
    );
  return { ...s, bot, send, list, pending };
}

test("negotiated permissions reject unassigned runs, persist pending requests once, and replay scoped decisions", async () => {
  const pushes: { to: string; body: string; data: Record<string, string> }[] = [];
  const app = await harness({
    push: {
      fetch: async (_url, options) => {
        const batch = JSON.parse(String(options.body)) as typeof pushes;
        pushes.push(...batch);
        return Response.json({ data: batch.map(() => ({ status: "ok" })) });
      },
    },
  });
  const s = await provision(app.url);
  const peer = await app.startPeer();
  const other = await provision(peer.url);
  let runner = new FixtureRunner(app.url, s.headers);
  const outsider = new FixtureRunner(peer.url, other.headers);
  try {
    const token = "ExpoPushToken[approval-owner]";
    await s.client.pushTokens.register({ token, platform: "ios", locale: "zh" });
    const english = "ExpoPushToken[approval-owner-en]";
    await s.client.pushTokens.register({ token: english, platform: "android" });
    await other.client.pushTokens.register({
      token: "ExpoPushToken[approval-outsider]",
      platform: "ios",
    });
    expect(await hello(runner)).toMatchObject({ approval_requests: true });
    await hello(outsider);
    const normal = await s.create();
    await accept(runner, normal.id);
    const manual = request(normal.id);
    runner.send("approvalRequest", manual);
    expect(await runner.take("run.approval_decision", normal.id)).toMatchObject({
      request_id: manual.request_id,
      decision: "reject",
    });
    const unknown = request(Bun.randomUUIDv7());
    runner.send("approvalRequest", unknown);
    expect(await runner.take("run.approval_decision", unknown.run_id)).toMatchObject({
      decision: "reject",
    });
    const runId = await s.send();
    await accept(runner, runId);
    const permission = request(runId);
    outsider.send("approvalRequest", permission);
    expect(await outsider.take("run.approval_decision", runId)).toMatchObject({
      decision: "reject",
    });
    expect(await s.list()).toEqual([]);
    runner.send("approvalRequest", permission);
    runner.send("approvalRequest", permission);
    const pending = (await s.pending(runId))!;
    expect(pending).toMatchObject({
      kind: "shell_command",
      payload: { target: permission.target },
    });
    expect(await s.read(runId)).toMatchObject({ status: "running" });
    expect(
      (
        await s.client.messages.send({
          botId: s.bot.id,
          content: "While the tool waits",
          dispatch: false,
        })
      ).runId,
    ).toBeNull();
    await waitFor(
      () => pushes,
      (items) => items.length > 0,
      "approval push",
    );
    expect(pushes.find(({ to }) => to === token)?.body).toBe("有一个 Bot 正在等待你的审批。");
    expect(pushes.find(({ to }) => to === english)?.body).toBe(
      "A Bot is waiting for your approval.",
    );
    expect(pushes.map(({ to, data }) => ({ to, data }))).toEqual(
      expect.arrayContaining([
        {
          to: token,
          data: {
            type: "approval.requested",
            workspaceId: s.workspace.id,
            approvalId: pending.id,
            botId: s.bot.id,
          },
        },
      ]),
    );
    expect(pushes).toHaveLength(2);
    expect(await s.list()).toHaveLength(1);
    const client = rpc(peer.url, { cookie: s.cookie });
    await client.approvals.decide({ approvalId: pending.id, decision: "approve" });
    expect(await runner.take("run.approval_decision", runId)).toEqual({
      type: "run.approval_decision",
      run_id: runId,
      request_id: permission.request_id,
      decision: "approve",
    });
    runner.close();
    runner = new FixtureRunner(peer.url, s.headers);
    await hello(runner, [runId]);
    runner.send("approvalRequest", permission);
    expect(await runner.take("run.approval_decision", runId)).toMatchObject({
      request_id: permission.request_id,
      decision: "approve",
    });
    runner.send("approvalRequest", {
      ...permission,
      target: { kind: "command", value: "different target" },
    });
    expect(await runner.take("run.approval_decision", runId)).toMatchObject({ decision: "reject" });
    await s.client.approvalRules.upsert({
      workspaceId: s.workspace.id,
      target: permission.target,
      effect: "block",
    });
    runner.send("approvalRequest", permission);
    expect(await runner.take("run.approval_decision", runId)).toMatchObject({ decision: "reject" });
    expect(await s.list()).toHaveLength(1);
    expect(pushes).toHaveLength(2);
  } finally {
    await app.close();
    runner.close();
    outsider.close();
  }
}, 12_000);

test("maintenance sends an expired external permission to the assigned runner exactly once", async () => {
  const app = await harness();
  const s = await provision(app.url);
  const runner = new FixtureRunner(app.url, s.headers);
  try {
    const peer = await app.startPeer();
    await hello(runner);
    const { runId } = await dispatchBotMessage(peer.botServices, {
      botId: s.bot.id,
      workspaceId: s.workspace.id,
      source: "external",
      content: "Unattended work",
    });
    await accept(runner, runId!);
    const permission = request(runId!);
    runner.send("approvalRequest", permission);
    const pending = (await s.pending(runId!))!;
    expect(pending.expiresAt).not.toBeNull();
    await app.db
      .update(approvals)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(approvals.id, pending.id));
    expect(await runner.take("run.approval_decision", runId!)).toMatchObject({
      request_id: permission.request_id,
      decision: "reject",
    });
    expect(await s.client.approvals.get({ approvalId: pending.id })).toMatchObject({
      status: "expired",
      decidedBy: null,
    });
    expect(
      (await s.client.messages.list({ botId: s.bot.id })).filter(
        (m) => m.kind === "text" && m.approvalId === pending.id,
      ),
    ).toHaveLength(1);
    expect(await s.read(runId!)).toMatchObject({ status: "running" });
    await s.client.runs.cancel({ runId: runId! });
    await runner.take("run.cancel", runId!);
    runner.send("approvalRequest", request(runId!));
    expect(await runner.take("run.approval_decision", runId!)).toMatchObject({
      decision: "reject",
    });
    expect(await s.list()).toHaveLength(1);
  } finally {
    await app.close();
    runner.close();
  }
});
