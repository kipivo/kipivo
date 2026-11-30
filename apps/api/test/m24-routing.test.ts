import { expect, test } from "bun:test";
import { FixtureRunner, harness, login, rpc, scenario } from "./harness";

test("project, task and Bot labels fence dispatch without excluding legacy runners on ordinary tasks", async () => {
  const app = await harness();
  const actor = await scenario(app.url);
  const registration = await actor.client.runners.register({
    workspaceId: actor.workspace.id,
    name: "Labeled fixture",
  });
  const headers = { authorization: "Bearer " + registration.runnerToken };
  await rpc(app.url, headers).binding.link({
    projectId: actor.project.id,
    localPath: "/local/fixture",
  });
  const legacy = new FixtureRunner(app.url, actor.headers);
  const labeled = new FixtureRunner(app.url, headers);
  try {
    await legacy.hello();
    const unrestricted = await actor.create();
    await legacy.take("run.start", unrestricted.id);
    await labeled.hello([], {
      executors: ["mock"],
      max_concurrency: 2,
      labels: ["macos-ios", "gpu", "bot"],
    });
    await actor.client.projects.update({
      projectId: actor.project.id,
      requiredLabels: ["macos-ios"],
    });
    const task = await actor.client.tasks.create({
      projectId: actor.project.id,
      title: "Task label fixture",
      prompt: "Test routing",
      requiredLabels: ["gpu"],
    });
    const routed = await actor.client.runs.create({ taskId: task.id, executor: "mock" });
    await labeled.take("run.start", routed.id);
    const blockedTask = await actor.client.tasks.create({
      projectId: actor.project.id,
      title: "Unavailable label fixture",
      prompt: "Test routing",
      requiredLabels: ["linux"],
    });
    const blocked = await actor.client.runs.create({ taskId: blockedTask.id, executor: "mock" });
    const bot = await actor.client.bots.create({
      workspaceId: actor.workspace.id,
      defaultProjectId: actor.project.id,
      name: "Routing fixture",
      rolePrompt: "Fixture only",
      defaultExecutor: "mock",
      requiredLabels: ["bot"],
    });
    const { runId } = await actor.client.messages.send({
      botId: bot.id,
      content: "Test Bot routing",
    });
    expect(runId).toBeTruthy();
    await labeled.take("run.start", runId!);
    expect(await actor.read(blocked.id)).toMatchObject({ status: "queued", runnerId: null });
    expect(await actor.read(routed.id)).toMatchObject({ runnerId: registration.runnerId });
  } finally {
    labeled.close();
    legacy.close();
    await app.close();
  }
}, 15_000);

test("prompt links resolve authorized UUIDs and unique workspace slugs without creating tasks or runs", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const outsider = await login(app.url);
    const { id: projectId } = actor.project;
    const workspace = actor.workspace.id;
    const text = "Only prefill this";
    const link = { project: projectId, text };
    const result = { projectId, workspaceId: workspace, text };
    expect(await actor.client.projects.resolvePromptLink(link)).toEqual(result);
    expect(
      await actor.client.projects.resolvePromptLink({ project: "example", workspace, text }),
    ).toEqual(result);
    await expect(outsider.client.projects.resolvePromptLink(link)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      outsider.client.projects.resolvePromptLink({ project: "example", workspace, text }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      actor.client.projects.resolvePromptLink({ ...link, workspace: outsider.workspace.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      actor.client.projects.resolvePromptLink({ project: "example", text }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      actor.client.projects.resolvePromptLink({ ...link, text: "\0" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await actor.client.projects.create({
      workspaceId: workspace,
      name: "EXAMPLE",
      repoUrl: "https://example.test/second.git",
      defaultBranch: "main",
    });
    await expect(
      actor.client.projects.resolvePromptLink({ project: "example", workspace, text }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await actor.client.tasks.list({ projectId })).toHaveLength(1);
    expect(await actor.client.runs.list({ taskId: actor.task.id })).toHaveLength(0);
  } finally {
    await app.close();
  }
}, 15_000);

test("progress signals use only opted-in Android devices and omit private Run data", async () => {
  const { createRunProgressPush } = await import("../src/push");
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const run = await actor.create();
    const android = "ExponentPushToken[ProgressFixture]";
    await actor.client.pushTokens.register({
      token: android,
      platform: "android",
      runProgress: true,
    });
    await actor.client.pushTokens.register({
      token: "ExponentPushToken[PreviousApp]",
      platform: "android",
    });
    await actor.client.pushTokens.register({
      token: "ExponentPushToken[AppleFixture]",
      platform: "ios",
      runProgress: true,
    });
    const collected: unknown[] = [];
    await createRunProgressPush(app.db, {
      fetch: async (_url, request) => {
        const body = JSON.parse(String(request.body));
        collected.push(...body);
        return Response.json({ data: body.map(() => ({ status: "ok" })) });
      },
    })(run.id);
    expect(collected).toEqual([
      {
        to: android,
        priority: "high",
        _contentAvailable: true,
        ttl: 120,
        data: {
          type: "run_progress",
          runId: run.id,
          taskId: actor.task.id,
          workspaceId: actor.workspace.id,
        },
      },
    ]);
  } finally {
    await app.close();
  }
}, 15_000);
