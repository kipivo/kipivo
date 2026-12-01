import { expect, test } from "bun:test";
import { RedisClient } from "bun";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { eq } from "drizzle-orm";
import { runs } from "@kipivo/db/schema";
import {
  maintenanceLeaseKey,
  runnerLeaseDeadlinesKey,
  runnerOnlineKey,
} from "../src/runners/runner-leases";
import { FixtureRunner, harness, rpc, scenario, waitFor } from "./harness";

const legacyCapabilities = { executors: ["mock"], max_concurrency: 1 };

async function activeRun(s: Awaited<ReturnType<typeof scenario>>, runner: FixtureRunner) {
  const run = await s.create();
  await runner.take("run.start", run.id);
  runner.send("accepted", { run_id: run.id });
  await s.waitStatus(run.id, "running");
  return run;
}

async function reviewableRun(s: Awaited<ReturnType<typeof scenario>>, runner: FixtureRunner) {
  const run = await activeRun(s, runner);
  runner.send("diff", { run_id: run.id });
  runner.send("checks", { run_id: run.id });
  runner.send("finished", { run_id: run.id });
  return s.waitStatus(run.id, "awaiting_review");
}

test("RPC wakes only eligible runners across instances and reassigns when a runner disconnects", async () => {
  const app = await harness({ sweepMs: 60_000 });
  try {
    const peer = await app.startPeer();
    const s = await scenario(app.url);
    const unrelated = await scenario(app.url);
    const otherRunner = new FixtureRunner(peer.url, unrelated.headers);
    const runner = new FixtureRunner(peer.url, s.headers);
    await runner.hello();
    await otherRunner.hello();
    // A prior run can be waiting for a wake. A global wake would start it as a side effect.
    // Finish the hello wake before inserting this sentinel directly in the database.
    otherRunner.send("runner_ping");
    await otherRunner.take("pong");
    const [sentinel] = await app.db
      .insert(runs)
      .values({ taskId: unrelated.task.id, executor: "mock" })
      .returning();
    const run = await s.create();
    expect(await runner.take("run.start", run.id)).toMatchObject({ project_id: s.project.id });
    otherRunner.send("runner_ping");
    expect(await otherRunner.next()).toEqual({ type: "pong" });
    expect((await unrelated.read(sentinel!.id)).status).toBe("queued");

    const backup = await s.client.runners.register({ workspaceId: s.workspace.id, name: "backup" });
    const headers = { authorization: `Bearer ${backup.runnerToken}` };
    await rpc(app.url, headers).binding.link({ projectId: s.project.id, localPath: "/backup" });
    const replacement = new FixtureRunner(app.url, headers);
    await replacement.hello();
    runner.close();
    expect(await replacement.take("run.start", run.id)).toMatchObject({ project_id: s.project.id });
  } finally {
    await app.close();
  }
});

test("sends cleanup to the current instance after persisting runner results and acknowledging events", async () => {
  const app = await harness({ sweepMs: 60_000 });
  try {
    const peer = await app.startPeer();
    const s = await scenario(app.url);
    const stale = new FixtureRunner(app.url, s.headers);
    await stale.hello();
    const runner = new FixtureRunner(peer.url, s.headers);
    await runner.hello();

    const rejected = await reviewableRun(s, runner);
    const child = await s.client.runs.reject({ runId: rejected.id, feedback: "Add another test" });
    expect(await runner.take("run.cleanup", rejected.id)).toEqual({
      type: "run.cleanup",
      run_id: rejected.id,
    });
    expect(await runner.take("run.start", child.id)).toMatchObject({
      type: "run.start",
      run_id: child.id,
    });
    const staleClosed = new Promise<string>((resolve) => {
      if (stale.socket.readyState === WebSocket.CLOSED) resolve("closed");
      else stale.socket.addEventListener("close", (event) => resolve(event.reason), { once: true });
    });
    if (stale.socket.readyState === WebSocket.OPEN) stale.send("runner_ping");
    expect(await staleClosed).not.toBe("");

    runner.send("accepted", { run_id: child.id });
    await s.waitStatus(child.id, "running");
    runner.send("events", { run_id: child.id });
    runner.send("failed", { run_id: child.id });
    expect(await runner.next()).toEqual({ type: "ack", run_id: child.id, seq: 2 });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: child.id });
    expect((await s.read(child.id)).status).toBe("failed");

    const cancelled = await activeRun(s, runner);
    await s.client.runs.cancel({ runId: cancelled.id });
    await runner.take("run.cancel", cancelled.id);
    runner.send("cancelled", { run_id: cancelled.id });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: cancelled.id });

    const merged = await reviewableRun(s, runner);
    await s.client.runs.approve({ runId: merged.id, headSha: fixtures.finished.message.head_sha });
    await runner.take("run.merge", merged.id);
    runner.send("merged", { run_id: merged.id });
    expect(await runner.next()).toEqual({ type: "run.cleanup", run_id: merged.id });
  } finally {
    await app.close();
  }
});

test("legacy online sockets receive no cleanup frame and reconnect cleanup covers both legacy and offline runners", async () => {
  const app = await harness({ sweepMs: 60_000 });
  try {
    const s = await scenario(app.url);
    const legacy = new FixtureRunner(app.url, s.headers);
    await legacy.hello([], legacyCapabilities);
    const failed = await activeRun(s, legacy);
    legacy.send("failed", { run_id: failed.id });
    legacy.send("runner_ping");
    expect(await legacy.next()).toEqual({ type: "pong" });
    legacy.close();
    await s.online(false);

    const offline = new FixtureRunner(app.url, s.headers);
    expect(
      (await offline.hello([{ run_id: failed.id, last_acked_seq: 0 }], legacyCapabilities))
        .cleanup_run_ids,
    ).toEqual([failed.id]);
    const rejected = await reviewableRun(s, offline);
    offline.close();
    await s.online(false);
    await s.client.runs.reject({ runId: rejected.id, feedback: "Try again" });
    const returning = new FixtureRunner(app.url, s.headers);
    expect(
      (await returning.hello([{ run_id: rejected.id, last_acked_seq: 0 }])).cleanup_run_ids,
    ).toEqual([rejected.id]);
  } finally {
    await app.close();
  }
});

test("the distributed maintenance lease gates dispatch deadlines and lost-run recovery across instances", async () => {
  const app = await harness({ sweepMs: 40, lostGraceMs: 1 });
  const redis = new RedisClient(app.redisUrl);
  const lock = maintenanceLeaseKey(app.databaseName);
  try {
    const peer = await app.startPeer();
    const s = await scenario(app.url);
    const runner = new FixtureRunner(peer.url, s.headers);
    await runner.hello();
    // Wait for any in-flight maintenance pass to relinquish the lease before holding it.
    await waitFor(
      () => redis.send("SET", [lock, "held-by-test", "NX", "PX", "5000"]),
      (reply) => reply === "OK",
      "maintenance lease",
    );
    const run = await s.create();
    await runner.take("run.start", run.id);
    await app.db
      .update(runs)
      .set({ dispatchDeadline: new Date(0) })
      .where(eq(runs.id, run.id));
    await Bun.sleep(150);
    expect(await redis.get(lock)).toBe("held-by-test");
    const [pending] = await app.db.select().from(runs).where(eq(runs.id, run.id));
    expect(pending?.dispatchDeadline?.getTime()).toBe(0);
    await redis.del(lock);
    await runner.take("run.start", run.id);
    runner.send("accepted", { run_id: run.id });
    await s.waitStatus(run.id, "running");

    // Simulate a dead control-plane instance with no WebSocket close callback.
    const runnerId = s.registration.runnerId;
    await redis.del(runnerOnlineKey(runnerId));
    await redis.send("ZADD", [runnerLeaseDeadlinesKey(app.databaseName), "0", runnerId]);
    expect((await s.waitStatus(run.id, "failed")).errorCode).toBe("runner_lost");
  } finally {
    redis.close();
    await app.close();
  }
});
