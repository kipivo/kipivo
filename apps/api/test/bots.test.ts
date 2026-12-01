import { expect, test } from "bun:test";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { eq } from "drizzle-orm";
import { dispatchBotMessage } from "../src/bots/bots";
import { approvals, tasks } from "@kipivo/db/schema";
import { FixtureRunner, harness, login, rpc, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
const headSha = fixtures.finished.message.head_sha;

function createMockBot(actor: Actor, approvalMode: "ask" | "auto" | "never" = "ask") {
  return actor.client.bots.create({
    workspaceId: actor.workspace.id,
    name: "Teammate",
    rolePrompt: "Remember what you told the user.",
    defaultProjectId: actor.project.id,
    defaultExecutor: "mock",
    approvalMode,
  });
}

async function finish(runner: FixtureRunner, runId: string, truncated = false) {
  const start = await runner.take("run.start", runId);
  runner.send("accepted", { run_id: runId });
  runner.send("diff", { run_id: runId, truncated });
  runner.send("checks", { run_id: runId });
  runner.send("finished", { run_id: runId, summary: "The durable assistant reply." });
  return start;
}

async function waitApproval(
  s: Actor,
  botId: string,
  runId: string,
  status: "pending" | "approved" | "rejected",
) {
  return (await waitFor(
    async () =>
      (await s.client.approvals.list({ botId })).find(
        (approval) => approval.runId === runId && approval.status === status,
      ),
    Boolean,
    `${status} approval`,
  ))!;
}

test("bot CRUD and activity use workspace ownership, and soft delete preserves historic runs", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const other = await scenario(app.url);
    const bot = await createMockBot(s);
    expect(await s.client.bots.list({ workspaceId: s.workspace.id })).toEqual([bot]);
    expect(await s.client.bots.get({ botId: bot.id })).toEqual(bot);
    await expect(
      s.client.bots.update({ botId: bot.id, defaultProjectId: other.project.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const request of [
      () => other.client.bots.get({ botId: bot.id }),
      () => other.client.bots.list({ workspaceId: s.workspace.id }),
      () => other.client.bots.activity({ workspaceId: s.workspace.id }),
      () => other.client.bots.update({ botId: bot.id, name: "Other" }),
      () => other.client.bots.delete({ botId: bot.id }),
      () => other.client.messages.list({ botId: bot.id }),
      () => other.client.messages.send({ botId: bot.id, content: "Other" }),
      () => other.client.approvals.list({ botId: bot.id }),
      () => other.client.approvalRules.list({ workspaceId: s.workspace.id }),
      () =>
        other.client.approvalRules.upsert({
          workspaceId: s.workspace.id,
          target: { kind: "tool", value: "filter" },
          effect: "block",
        }),
    ])
      await expect(request()).rejects.toMatchObject({ code: "NOT_FOUND" });
    const sent = await s.client.messages.send({ botId: bot.id, content: "A background task" });
    const run = await s.read(sent.runId!);
    expect(run).toMatchObject({ botId: bot.id, messageId: sent.message.id, status: "queued" });
    expect(await s.client.bots.activity({ workspaceId: s.workspace.id })).toEqual({
      runs: [
        {
          id: run.id,
          taskId: run.taskId,
          projectId: s.project.id,
          title: "A background task",
          botId: bot.id,
          status: "queued",
        },
      ],
      approvals: [],
    });
    expect(
      await s.client.bots.update({
        botId: bot.id,
        name: "Renamed",
        defaultProjectId: null,
        defaultModel: "mock-model",
        approvalMode: "auto",
      }),
    ).toMatchObject({
      name: "Renamed",
      defaultProjectId: null,
      defaultModel: "mock-model",
      approvalMode: "auto",
    });
    expect(
      (await s.client.messages.send({ botId: bot.id, content: "No target project" })).runId,
    ).toBeNull();
    expect(await s.client.bots.delete({ botId: bot.id })).toEqual({});
    expect(await s.client.bots.list({ workspaceId: s.workspace.id })).toEqual([]);
    await expect(
      s.client.messages.send({ botId: bot.id, content: "Archived" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await s.read(run.id)).toEqual(run);
  } finally {
    await app.close();
  }
});

test("ask preserves a live conversation, emits SSE, and approves only the reviewed head", async () => {
  const app = await harness();
  const s = await scenario(app.url);
  const runner = new FixtureRunner(app.url, s.headers);
  const stream = await fetch(new URL(`/sse?topic=workspace:${s.workspace.id}`, app.url), {
    headers: { cookie: s.cookie },
    signal: AbortSignal.timeout(8_000),
  });
  const reader = stream.body!.getReader();
  try {
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
    const bot = await createMockBot(s);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      `event: invalidate\ndata: workspace:${s.workspace.id}\n\n`,
    );
    await runner.hello();
    const first = await s.client.messages.send({ botId: bot.id, content: "Initial task" });
    const start = await runner.take("run.start", first.runId!);
    expect(start.prompt).toContain(bot.rolePrompt);
    runner.send("accepted", { run_id: first.runId });
    await s.waitStatus(first.runId!, "running");
    expect(
      (
        await s.client.messages.send({
          botId: bot.id,
          content: "During execution",
          dispatch: false,
        })
      ).runId,
    ).toBeNull();
    runner.send("diff", { run_id: first.runId, truncated: true });
    runner.send("checks", { run_id: first.runId });
    runner.send("finished", { run_id: first.runId, summary: "The durable assistant reply." });
    runner.send("finished", { run_id: first.runId, summary: "Duplicate summary ignored." });
    const approval = await waitApproval(s, bot.id, first.runId!, "pending");
    expect(approval).toMatchObject({
      expiresAt: null,
      payload: { headSha, requiresTruncationConfirmation: true },
    });
    const other = await login(app.url);
    await expect(other.client.approvals.get({ approvalId: approval.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      other.client.approvals.decide({ approvalId: approval.id, decision: "approve" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      s.client.runs.approve({ runId: first.runId!, headSha, confirmTruncated: true }),
    ).rejects.toMatchObject({ code: "INVALID_RUN_TRANSITION" });
    await expect(
      s.client.runs.create({ taskId: (await s.read(first.runId!)).taskId, executor: "mock" }),
    ).rejects.toMatchObject({ code: "INVALID_RUN_TRANSITION" });
    await expect(
      s.client.approvals.decide({ approvalId: approval.id, decision: "approve" }),
    ).rejects.toMatchObject({ code: "TRUNCATED_DIFF_UNCONFIRMED" });
    const second = await s.client.messages.send({ botId: bot.id, content: "During approval" });
    expect((await runner.take("run.start", second.runId!)).prompt).toContain(
      "assistant: The durable assistant reply.",
    );
    const messages = await s.client.messages.list({ botId: bot.id });
    expect(messages.filter((m) => m.role === "assistant")).toMatchObject([
      { runId: first.runId, content: "The durable assistant reply." },
    ]);
    expect(messages.some((m) => m.kind === "approval_card" && m.approvalId === approval.id)).toBe(
      true,
    );
    expect(await s.client.messages.list({ botId: bot.id, before: second.message.id })).toEqual(
      messages.filter((m) => m.id < second.message.id),
    );
    expect(
      await s.client.approvals.decide({
        approvalId: approval.id,
        decision: "approve",
        confirmTruncated: true,
        addAllow: true,
      }),
    ).toMatchObject({ status: "approved", decidedBy: expect.any(String) });
    expect(await runner.take("run.merge", first.runId!)).toMatchObject({ head_sha: headSha });
    runner.send("merged", { run_id: first.runId });
    await s.waitStatus(first.runId!, "merged");
    expect(await s.client.approvalRules.list({ workspaceId: s.workspace.id })).toMatchObject([
      { target: approval.payload.target, effect: "allow" },
    ]);
  } finally {
    await reader.cancel();
    await app.close();
    runner.close();
  }
}, 12_000);

test("auto falls back to ask, never merges safely, and hard blocks outrank allows and human approval", async () => {
  const app = await harness();
  const s = await scenario(app.url);
  const other = await scenario(app.url);
  const runner = new FixtureRunner(app.url, s.headers);
  try {
    await runner.hello([], { executors: ["mock"], max_concurrency: 2, cleanup_push: true });
    const auto = await createMockBot(s, "auto");
    const never = await createMockBot(s, "never");
    const send = async (botId: string) =>
      (await s.client.messages.send({ botId, content: "Do work" })).runId!;
    const automatic = await send(auto.id);
    await finish(runner, automatic);
    const pending = await waitApproval(s, auto.id, automatic, "pending");
    const rule = (effect: "allow" | "block") =>
      s.client.approvalRules.upsert({
        workspaceId: s.workspace.id,
        target: pending.payload.target,
        effect,
      });
    const unguarded = await send(never.id);
    await finish(runner, unguarded);
    await runner.take("run.merge", unguarded);
    await waitApproval(s, never.id, unguarded, "approved");
    runner.send("conflict", { run_id: unguarded });
    await s.waitStatus(unguarded, "awaiting_review");
    await waitApproval(s, never.id, unguarded, "pending");
    const allow = await rule("allow");
    expect(await rule("allow")).toEqual(allow);
    const block = await rule("block");
    await expect(other.client.approvalRules.remove({ ruleId: block.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      await s.client.approvals.decide({
        approvalId: pending.id,
        decision: "approve",
        addAllow: true,
      }),
    ).toMatchObject({ status: "rejected" });
    await runner.take("run.cleanup", automatic);
    const blocked = await send(never.id);
    await finish(runner, blocked);
    await runner.take("run.cleanup", blocked);
    expect(await s.read(blocked)).toMatchObject({ status: "rejected" });
    await waitApproval(s, never.id, blocked, "rejected");
    await s.client.approvalRules.remove({ ruleId: block.id });
    expect(await s.client.approvalRules.list({ workspaceId: s.workspace.id })).toEqual([allow]);
    const allowed = await send(auto.id);
    await finish(runner, allowed);
    await runner.take("run.merge", allowed);
    const truncated = await send(never.id);
    await finish(runner, truncated, true);
    expect(await waitApproval(s, never.id, truncated, "pending")).toMatchObject({
      payload: { requiresTruncationConfirmation: true },
    });
  } finally {
    await app.close();
    runner.close();
  }
});

test("routine and external dispatch set 30 minute expiry and multi-instance expiry is idempotent", async () => {
  const app = await harness();
  const s = await scenario(app.url);
  const runner = new FixtureRunner(app.url, s.headers);
  try {
    const bot = await createMockBot(s);
    const peer = await app.startPeer();
    const client = rpc(peer.url, { cookie: s.cookie });
    await runner.hello([], { executors: ["mock"], max_concurrency: 2, cleanup_push: true });
    for (const source of ["routine", "external"] as const) {
      const startedAt = Date.now();
      const { runId, message } = await dispatchBotMessage(peer.botServices, {
        workspaceId: s.workspace.id,
        botId: bot.id,
        source,
        content: `${source} work`,
      });
      expect(message.kind).toBe(source === "routine" ? "routine_report" : "text");
      await finish(runner, runId!);
      const pending = await waitApproval(s, bot.id, runId!, "pending");
      expect(Date.parse(pending.expiresAt!)).toBeGreaterThanOrEqual(startedAt + 30 * 60_000);
      expect(Date.parse(pending.expiresAt!)).toBeLessThan(Date.now() + 30 * 60_000 + 100);
      await app.db
        .update(approvals)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(approvals.id, pending.id));
      const result = await client.approvals.decide({ approvalId: pending.id, decision: "approve" });
      expect(result.status).toBe("expired");
      await runner.take("run.cleanup", runId!);
      expect(await s.read(runId!)).toMatchObject({ status: "rejected" });
      expect(
        (await s.client.messages.list({ botId: bot.id })).filter(
          (m) => m.approvalId === pending.id && m.kind === "text",
        ),
      ).toMatchObject([{ content: "Approval expired." }]);
    }
  } finally {
    await app.close();
    runner.close();
  }
});

test("Bot dispatch respects the run prompt's UTF-16 bound and preserves whole characters", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const bot = await createMockBot(s);
    await s.client.bots.update({ botId: bot.id, rolePrompt: "🐈".repeat(16_000) });
    for (const length of [30_000, 31_998, 32_000]) {
      const content = "🌱".repeat(length / 2);
      const result = await s.client.messages.send({ botId: bot.id, content });
      const run = await s.read(result.runId!);
      const [task] = await app.db.select().from(tasks).where(eq(tasks.id, run.taskId));
      expect(task!.prompt.endsWith(content)).toBe(true);
      expect(task!.prompt).not.toContain("�");
      expect(task!.prompt.length).toBeLessThanOrEqual(32_000);
    }
  } finally {
    await app.close();
  }
});
