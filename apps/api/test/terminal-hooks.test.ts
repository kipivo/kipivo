import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { approvals } from "@kipivo/db/schema";
import { FixtureRunner, harness, post, scenario, waitFor } from "./harness";

const root = "/api/runner/terminal-hooks";

test("terminal approvals are short-lived, owned, and selected once across local and remote replies", async () => {
  const deliveries: unknown[] = [];
  const app = await harness({
    push: {
      fetch: async (_endpoint, init) => {
        deliveries.push(...JSON.parse(String(init?.body)));
        return Response.json({ data: [{ status: "ok" }] });
      },
    },
  });
  try {
    const owner = await scenario(app.url);
    const other = await scenario(app.url);
    const runner = (path: string, body: unknown) => post(app.url, root + path, body, owner.headers);
    const foreign = (path: string, body: unknown) =>
      post(app.url, root + path, body, other.headers);
    const payload = () => ({
      requestId: Bun.randomUUIDv7(),
      expiresAtMs: Date.now() + 12_000,
      concurrent: true,
      meta: { agent: "codex", projectId: owner.project.id, terminalApp: "iterm" },
      kind: "external_action",
      tool: "Tool",
    });
    const register = async (input: ReturnType<typeof payload> & Record<string, unknown>) => {
      const response = await runner("", input);
      expect(response.status).toBe(200);
      return response.json() as Promise<
        { accepted: false } | { accepted: true; approvalId: string }
      >;
    };

    const create = async (input: Parameters<typeof register>[0]) => {
      const result = await register(input);
      if (!result.accepted) throw new Error("Expected an approval");
      return result;
    };

    expect(await (await runner("", payload())).json()).toEqual({ accepted: false });
    expect((await post(app.url, root + "/away", { enabled: true })).status).toBe(401);
    expect((await runner("/away", { enabled: true })).ok).toBe(true);
    expect((await foreign("/away", { enabled: true })).ok).toBe(true);
    expect((await foreign("", payload())).status).toBe(400);
    expect((await runner("", { ...payload(), stdout: "private" })).status).toBe(400);
    await owner.client.pushTokens.register({
      token: "ExponentPushToken[terminal-mock]",
      platform: "ios",
    });

    const input = payload();
    const { approvalId } = await create(input);
    expect(
      (await owner.client.bots.activity({ workspaceId: owner.workspace.id })).approvals,
    ).toContainEqual(
      expect.objectContaining({
        id: approvalId,
        source: "terminal_hook",
        status: "pending",
        terminalRunnerId: owner.registration.runnerId,
        terminalMeta: {
          agent: "codex",
          projectId: owner.project.id,
          projectName: owner.project.name,
          terminalApp: "iterm",
        },
      }),
    );
    await waitFor(
      async () => deliveries.length,
      (length) => length >= 1,
      "terminal notification",
    );
    expect(deliveries[0]).toMatchObject({
      categoryId: "kipivo-approval",
      interruptionLevel: "time-sensitive",
      data: { type: "approval.requested", approvalId, workspaceId: owner.workspace.id },
    });
    expect(await (await foreign(`/${input.requestId}/claim`, {})).json()).toEqual({
      state: "closed",
    });
    await expect(
      other.client.approvals.quickDecide({ approvalId, decision: "approve" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await owner.client.approvals.quickDecide({ approvalId, decision: "approve" });
    expect(await (await runner(`/${input.requestId}/claim`, {})).json()).toEqual({
      state: "decided",
      decision: "approve",
    });
    expect(
      await (await runner(`/${input.requestId}/close`, { reason: "resolved_locally" })).json(),
    ).toEqual({ state: "remote" });

    const local = payload();
    const pending = await create(local);
    await owner.client.approvals.quickDecide({
      approvalId: pending.approvalId,
      decision: "reject",
    });
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(
        await (await runner(`/${local.requestId}/close`, { reason: "resolved_locally" })).json(),
      ).toEqual({ state: "resolved_locally" });
    }
    expect(await (await runner(`/${local.requestId}/claim`, {})).json()).toEqual({
      state: "closed",
    });
    expect(await owner.client.approvals.get({ approvalId: pending.approvalId })).toMatchObject({
      status: "resolved_locally",
    });
    const early = payload();
    await runner(`/${early.requestId}/close`, { reason: "resolved_locally" });
    expect(await register(early)).toEqual({ accepted: false });

    const fallback = payload();
    const edit = await create({
      ...fallback,
      concurrent: false,
      patchPreview: "--- a/file",
      patchTruncated: true,
    });
    for (const decision of ["approve", "reject"] as const) {
      await expect(
        owner.client.approvals.quickDecide({ approvalId: edit.approvalId, decision }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(
      (await runner(`/${fallback.requestId}/close`, { reason: "resolved_locally" })).status,
    ).toBe(409);
    await runner(`/${fallback.requestId}/close`, { reason: "fallback" });
    expect(await owner.client.approvals.get({ approvalId: edit.approvalId })).toMatchObject({
      status: "expired",
    });

    const question = payload();
    const { approvalId: questionId } = await create({
      ...question,
      kind: "agent_question",
      questions: [
        {
          id: "choice",
          prompt: "Choose",
          options: [{ id: "test", label: "Test" }],
          multiSelect: true,
        },
      ],
    });
    await expect(
      owner.client.approvals.quickDecide({ approvalId: questionId, decision: "approve" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const answers = { choice: ["test"] };
    await owner.client.approvals.decide({ approvalId: questionId, decision: "approve", answers });
    expect(await (await runner(`/${question.requestId}/claim`, {})).json()).toEqual({
      state: "decided",
      decision: "approve",
      answers,
    });

    const expired = payload();
    const last = await create(expired);
    await app.db
      .update(approvals)
      .set({ expiresAt: new Date(Date.now() - 10) })
      .where(eq(approvals.id, last.approvalId));
    expect(await (await runner(`/${expired.requestId}/claim`, {})).json()).toEqual({
      state: "closed",
    });
    expect((await runner("/away", { enabled: false })).ok).toBe(true);
    expect(await register(payload())).toEqual({ accepted: false });
  } finally {
    await app.close();
  }
});

test("dispatch sends a profile only to a runner that advertised it", async () => {
  const app = await harness();
  const owner = await scenario(app.url);
  let runner = new FixtureRunner(app.url, owner.headers);
  try {
    await runner.hello();
    const create = () =>
      owner.client.runs.create({ taskId: owner.task.id, executor: "mock", profile: "work" });
    await expect(create()).rejects.toMatchObject({ code: "CONFLICT" });
    runner.close();
    runner = new FixtureRunner(app.url, owner.headers);
    await runner.hello([], {
      executors: ["mock"],
      max_concurrency: 1,
      executor_profiles: { mock: ["work"] },
    });
    const run = await create();
    expect(await runner.take("run.start", run.id)).toMatchObject({ profile: "work" });
    expect(await owner.read(run.id)).toMatchObject({ profile: "work" });
  } finally {
    runner.close();
    await app.close();
  }
});
