import type { Submission, Task } from "@kipivo/protocol/tasks";
import { expect, test, vi } from "vitest";
import { createQueue, type Job, type Outcome, type TaskPorts, type TaskStore } from "./index.ts";

const owner = "guest";
const other = "a".repeat(64);
const sample = (overrides: Partial<Submission> = {}): Submission => ({
  type: "submit",
  title: "Example",
  id: crypto.randomUUID(),
  provider: crypto.randomUUID(),
  goal: "Synthetic input",
  project: "/example/project",
  dueAt: null,
  ...overrides,
});

function setup() {
  const rows = new Map<string, Job | "removed">();
  const jobs = () => [...rows.values()].filter((job) => job !== "removed");
  const store: TaskStore = {
    find: (owner, id) => rows.get(owner + id),
    save: (job) => {
      rows.set(job.owner + job.task.id, job);
    },
    list: (owner) =>
      jobs()
        .filter((job) => job.owner === owner)
        .map((job) => job.task),
    pending: () =>
      jobs()
        .filter(({ task }) => task.status === "queued" || task.status === "running")
        .sort((a, b) => (a.task.dueAt ?? a.task.createdAt) - (b.task.dueAt ?? b.task.createdAt)),
    remove: (owner, id) => {
      rows.set(owner + id, "removed");
    },
  };
  let now = 100;
  let alarm: { at: number; fire: () => void } | undefined;
  const runs: {
    job: Job;
    report: (stage: NonNullable<Task["activity"]>) => void;
    done: (value: Outcome) => void;
    abort: () => void;
  }[] = [];
  const ports: TaskPorts = {
    store,
    epoch: crypto.randomUUID(),
    clock: {
      now: () => now,
      schedule(delay, fire) {
        alarm = { at: now + delay, fire };
        return () => {
          alarm = undefined;
        };
      },
    },
    prepare: async () => ({ model: "Sample", project: "project", identity: "original" }),
    run(job, report) {
      expect(store.find(job.owner, job.task.id)).toMatchObject({ task: { status: "running" } });
      const { promise, resolve } = Promise.withResolvers<Outcome>();
      const abort = vi.fn();
      runs.push({ job, report, done: resolve, abort });
      return { result: promise, abort };
    },
    fatal: () => {
      throw new Error("Unexpected queue failure");
    },
  };
  const start = () => createQueue({ ...ports, epoch: crypto.randomUUID() });
  return {
    store,
    runs,
    start,
    advance: (at: number) => {
      now = at;
      if (alarm && alarm.at <= at) alarm.fire();
    },
    ...start(),
  };
}

test("ready work takes precedence over a timer, and shutdown preserves delayed work", async () => {
  const { dispatch, advance, shutdown, runs, start, store } = setup();
  const future = sample({ dueAt: 400 });
  const ready = sample();
  await dispatch(owner, future);
  advance(200);
  expect(runs).toHaveLength(0);
  await dispatch(owner, ready);
  expect(runs[0]?.job.task.id).toBe(ready.id);
  runs[0]!.done({ answer: "Done" });
  await Promise.resolve();
  await Promise.resolve();
  shutdown();
  advance(500);
  expect(runs).toHaveLength(1);
  const next = start();
  expect(runs[1]?.job.task.id).toBe(future.id);
  next.shutdown();
  expect(store.find(owner, future.id)).toMatchObject({ task: { status: "interrupted" } });
  expect(store.find(owner, ready.id)).toMatchObject({
    task: { status: "completed" },
    answer: "Done",
  });
});

test("only a previously accepted submission can be acknowledged after its scheduled time", async () => {
  const { dispatch, advance, runs } = setup();
  const scheduled = sample({ dueAt: 200 });
  await expect(dispatch(owner, scheduled)).resolves.toEqual({ type: "ok" });
  advance(300);
  await expect(dispatch(owner, scheduled)).resolves.toEqual({ type: "ok" });
  await expect(dispatch(owner, sample({ dueAt: 200 }))).resolves.toEqual({
    type: "error",
    reason: "invalid",
  });
  expect(runs).toHaveLength(1);
});

test("running records are interrupted on recovery and only the current attempt can be canceled", async () => {
  const { dispatch, start, runs, store } = setup();
  const input = sample();
  await dispatch(owner, input);
  const { dispatch: recovered } = start();
  expect(runs).toHaveLength(1);
  const retry = { type: "retry", id: input.id, attempt: 1 } as const;
  await expect(recovered(owner, retry)).resolves.toEqual({ type: "ok" });
  expect(runs).toHaveLength(2);
  for (const type of ["cancel", "retry", "remove"] as const) {
    await expect(recovered(owner, { ...retry, type })).resolves.toMatchObject({
      reason: "conflict",
    });
  }
  const cancel = { type: "cancel", id: input.id, attempt: 2 } as const;
  await recovered(owner, cancel);
  expect(runs[1]?.abort).toHaveBeenCalledOnce();
  runs[1]?.report("list");
  runs[1]?.done({ answer: "Too late" });
  await Promise.resolve();
  expect(store.find(owner, input.id)).toMatchObject({
    task: { status: "canceled", activity: null },
    answer: null,
  });
});

test("same id is idempotent, scoped to an owner, and cannot resurrect removed data", async () => {
  const { dispatch, runs } = setup();
  const input = sample();
  await dispatch(owner, input);
  await expect(dispatch(owner, input)).resolves.toEqual({ type: "ok" });
  await expect(dispatch(owner, { ...input, goal: "Changed" })).resolves.toMatchObject({
    reason: "conflict",
  });
  expect(runs).toHaveLength(1);
  await expect(dispatch(other, { type: "get", id: input.id })).resolves.toMatchObject({
    reason: "missing",
  });
  await expect(dispatch(other, { type: "stop" })).resolves.toMatchObject({ reason: "busy" });
  await dispatch(other, { ...input, title: "Second" });
  await expect(dispatch(owner, { type: "stop" })).resolves.toMatchObject({ reason: "busy" });
  const cancel = { type: "cancel", id: input.id, attempt: 1 } as const;
  await dispatch(owner, cancel);
  expect(runs[1]?.job.owner).toBe(other);
  await dispatch(owner, { ...cancel, type: "remove" });
  await expect(dispatch(owner, input)).resolves.toMatchObject({ reason: "conflict" });
  await expect(dispatch(owner, { type: "get", id: input.id })).resolves.toMatchObject({
    reason: "missing",
  });
  await expect(dispatch(other, { type: "get", id: input.id })).resolves.toMatchObject({
    task: { title: "Second" },
  });
});

test("sync reports bounded metadata, drops expired cursors and resets on restart", async () => {
  const { dispatch, runs, start } = setup();
  const input = sample();
  await dispatch(owner, input);
  const snapshot = await dispatch(owner, { type: "sync", cursor: null });
  if (snapshot.type !== "snapshot") throw new Error("Missing snapshot");
  const { cursor } = snapshot;
  runs[0]?.report("read");
  const delta = await dispatch(owner, { type: "sync", cursor });
  expect(delta).toMatchObject({ type: "changes", changes: [{ task: { activity: "read" } }] });
  for (const secret of [input.goal, input.project, input.provider]) {
    expect(JSON.stringify([snapshot, delta])).not.toContain(secret);
  }
  for (let i = 0; i < 260; i++) runs[0]?.report(i % 2 === 0 ? "list" : "read");
  await expect(dispatch(owner, { type: "sync", cursor })).resolves.toMatchObject({
    type: "snapshot",
  });
  await expect(start().dispatch(owner, { type: "sync", cursor })).resolves.toMatchObject({
    type: "snapshot",
    tasks: [{ status: "interrupted" }],
  });
});

test("a failed or oversized result cannot leak a partial answer or block the next task", async () => {
  const { dispatch, store, runs } = setup();
  const first = sample();
  const second = sample();
  await dispatch(owner, first);
  await dispatch(owner, second);
  runs[0]?.done({ answer: "x".repeat(128 * 1024 + 1) });
  await Promise.resolve();
  await Promise.resolve();
  expect(store.find(owner, first.id)).toMatchObject({
    task: { status: "failed", error: "limit" },
    answer: null,
  });
  expect(runs[1]?.job.task.id).toBe(second.id);
  runs[1]?.done({ error: "request" });
  await Promise.resolve();
  expect(store.find(owner, second.id)).toMatchObject({
    task: { status: "failed", error: "request" },
    answer: null,
  });
});
