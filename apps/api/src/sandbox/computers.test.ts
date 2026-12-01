import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { harness, login, scenario } from "../../test/harness";
import { bindings, bots, runs, sandboxComputers, workspaces } from "@kipivo/db/schema";
import { authenticateRunner } from "../runners/runner-tokens";
import { transitionRun } from "../runs";
import { createComputerService, lockComputer } from "./computers";
import type { SandboxProvider } from "./provider";

const registrationSecret = "sandbox-test-secret-32-characters-or-more";
type Fixture = Awaited<ReturnType<typeof harness>>;
type Actor = Awaited<ReturnType<typeof login>>;

function fakeProvider() {
  const started: { id: string; token: string }[] = [];
  const prepared: string[] = [];
  const stopped: string[] = [];
  let maySuspend = true;
  let onSuspend = () => Promise.resolve();
  const provider: SandboxProvider<"docker"> = {
    kind: "docker",
    async start(machine, registration) {
      started.push({ id: machine.id, token: registration.runnerToken });
    },
    async prepare(_machine, project) {
      prepared.push(project.id);
      return `/sandbox/${project.id}`;
    },
    async suspend(machine) {
      if (!maySuspend) return false;
      await onSuspend();
      stopped.push(machine.id);
      return true;
    },
    async browser(_machine, request) {
      return request;
    },
  };
  return {
    provider,
    started,
    prepared,
    stopped,
    setMaySuspend(value: boolean) {
      maySuspend = value;
    },
    pauseSuspend(callback: () => Promise<void>) {
      onSuspend = callback;
    },
  };
}

async function owner(app: Fixture, actor: Actor) {
  const [workspace] = await app.db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, actor.workspace.id));
  if (!workspace) throw new Error("Fixture workspace missing");
  return workspace.ownerId;
}

function bot(actor: Actor, name: string) {
  return actor.client.bots.create({
    workspaceId: actor.workspace.id,
    name,
    defaultExecutor: "mock",
    rolePrompt: "Mock work only",
  });
}

test("allocates one Team Computer per workspace and a separate Private Computer per Bot", async () => {
  const app = await harness();
  try {
    const actor = await login(app.url);
    const stranger = await login(app.url);
    const [userId, strangerId, first, second] = await Promise.all([
      owner(app, actor),
      owner(app, stranger),
      bot(actor, "First Bot"),
      bot(actor, "Second Bot"),
    ]);
    const fake = fakeProvider();
    const options = { provider: fake.provider, controlPlaneUrl: app.url.href, registrationSecret };
    const instance = createComputerService(app.db, options);
    const peer = createComputerService(app.db, options);
    const [a, b] = await Promise.all([
      instance.configure(userId, { botId: first.id, scope: "team" }),
      peer.configure(userId, { botId: second.id, scope: "team" }),
    ]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ scope: "team", botId: null, state: "suspended" });
    const [pa, pb] = await Promise.all([
      instance.configure(userId, { botId: first.id, scope: "private" }),
      peer.configure(userId, { botId: second.id, scope: "private" }),
    ]);
    expect(pa?.botId).toBe(first.id);
    expect(pb?.botId).toBe(second.id);
    expect(pa?.id).not.toBe(pb?.id);
    expect(await instance.configure(userId, { botId: first.id, scope: "private" })).toEqual(pa);
    expect(await instance.configure(userId, { botId: first.id, scope: "local" })).toBeNull();
    const [updated] = await app.db.select().from(bots).where(eq(bots.id, first.id));
    expect(updated?.sandboxComputerId).toBeNull();
    expect(await instance.list(userId, { workspaceId: actor.workspace.id })).toHaveLength(3);
    await expect(
      instance.list(strangerId, { workspaceId: actor.workspace.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      peer.configure(strangerId, { botId: second.id, scope: "team" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.started).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("prepares only assigned work and fences idle suspension against new work and browser leases", async () => {
  const app = await harness();
  try {
    const data = await scenario(app.url);
    const [userId, agent] = await Promise.all([owner(app, data), bot(data, "Cloud Bot")]);
    const fake = fakeProvider();
    const preparedBeforeWake: boolean[] = [];
    const options = {
      provider: fake.provider,
      controlPlaneUrl: app.url.href,
      registrationSecret,
      idleMs: 10,
      async onRunnerReady(runnerId: string) {
        const rows = await app.db
          .select()
          .from(bindings)
          .where(and(eq(bindings.runnerId, runnerId), eq(bindings.projectId, data.project.id)));
        preparedBeforeWake.push(rows[0]?.localPath === `/sandbox/${data.project.id}`);
      },
    };
    const instance = createComputerService(app.db, options);
    const peer = createComputerService(app.db, options);
    const computer = await instance.configure(userId, { botId: agent.id, scope: "private" });
    if (!computer) throw new Error("Fixture Computer missing");
    const local = await data.create();
    expect(await instance.ensureForRun(local.id)).toBeUndefined();
    const seedRun = () =>
      app.db.transaction(async (tx) => {
        await lockComputer(tx, computer.id);
        const [item] = await tx
          .insert(runs)
          .values({
            taskId: data.task.id,
            botId: agent.id,
            executor: "mock",
            sandboxComputerId: computer.id,
          })
          .returning({ id: runs.id });
        if (!item) throw new Error("Fixture Run missing");
        return item.id;
      });
    const runId = await seedRun();
    await Promise.all([instance.ensureQueued(), peer.ensureQueued()]);
    expect(fake.prepared).toEqual([data.project.id]);
    expect(preparedBeforeWake).toEqual([true]);
    const token = fake.started[0]?.token;
    if (!token) throw new Error("Fixture Runner credential missing");
    expect(token).toMatch(/^kr_[\w-]{43}$/);
    const runner = await authenticateRunner(
      app.db,
      new Headers({ authorization: `Bearer ${token}` }),
    );
    expect(runner).toMatchObject({ workspaceId: data.workspace.id, kind: "sandbox" });
    const future = () => new Date(Date.now() + 60_000);
    expect(await instance.suspendIdle(future())).toBe(0);
    await app.db.transaction(async (tx) => {
      await transitionRun(tx, runId, "queued", "dispatching", { runnerId: runner.id });
      await transitionRun(tx, runId, "dispatching", "running");
      await transitionRun(tx, runId, "running", "awaiting_review");
    });
    expect(
      await app.db.transaction((tx) => instance.browser(computer.id, { op: "observe" }, tx)),
    ).toEqual({ op: "observe" });
    fake.setMaySuspend(false);
    expect(await instance.suspendIdle(future())).toBe(0);
    fake.setMaySuspend(true);
    const entering = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    fake.pauseSuspend(async () => {
      entering.resolve();
      await resume.promise;
    });
    const suspension = instance.suspendIdle(future());
    await Promise.race([
      entering.promise,
      suspension.then(() => {
        throw new Error("Fixture did not reach the suspend command");
      }),
    ]);
    let inserted = false;
    const nextRun = seedRun().then((id) => {
      inserted = true;
      return id;
    });
    try {
      await Bun.sleep(60);
      expect(inserted).toBe(false);
    } finally {
      resume.resolve();
    }
    expect(await suspension).toBe(1);
    const next = await nextRun;
    const [suspended] = await app.db
      .select()
      .from(sandboxComputers)
      .where(eq(sandboxComputers.id, computer.id));
    expect(suspended?.state).toBe("suspended");
    await expect(instance.browser(computer.id, { op: "observe" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await peer.ensureForRun(next);
    expect(fake.started.map((start) => start.token)).toEqual([token, token]);
    expect(fake.stopped).toEqual([computer.id]);
  } finally {
    await app.close();
  }
});
