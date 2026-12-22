import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "vitest";
import { taskClient, TaskError, type Task } from "./tasks.js";

const cursor = randomUUID() + ":1";
const task: Task = {
  id: randomUUID(),
  title: "Example",
  project: "project",
  model: "sample",
  createdAt: 10,
  updatedAt: 10,
  dueAt: null,
  attempt: 1,
  status: "queued",
  error: null,
  activity: null,
};

test("the client advances its cursor and accepts only full snapshots after a reset", async () => {
  const newer = { ...task, id: randomUUID(), createdAt: 20 };
  const next = randomUUID() + ":2";
  const replies = [
    { type: "snapshot", cursor, tasks: [task] },
    { type: "changes", cursor, changes: [] },
    {
      type: "changes",
      cursor: next,
      changes: [
        { id: newer.id, task: newer },
        { id: task.id, task: { ...task, status: "completed" } },
      ],
    },
    { type: "changes", cursor: next, changes: [{ id: task.id, task: null }] },
    { type: "snapshot", cursor, tasks: [] },
  ];
  const cursors: (string | null)[] = [];
  const client = taskClient(async (action) => {
    assert.ok(action.type === "sync");
    cursors.push(action.cursor);
    return replies.shift();
  });
  const first = await client.sync();
  assert.equal(await client.sync(first), first);
  const changed = await client.sync(first);
  assert.deepEqual(
    changed.tasks.map((t) => t.status),
    ["queued", "completed"],
  );
  const removed = await client.sync(changed);
  assert.deepEqual(removed.tasks, [newer]);
  assert.deepEqual((await client.sync(removed)).tasks, []);
  assert.deepEqual(cursors, [null, cursor, cursor, next, next]);
});

test("malformed replies and mismatched details cannot inject data into a task list", async () => {
  const replies = [
    { type: "snapshot", cursor, tasks: [{ ...task, goal: "private" }] },
    { type: "changes", cursor, changes: [] },
    { type: "detail", task, goal: "another task", answer: null },
    { type: "offline" },
    { type: "error", reason: "busy" },
  ];
  const client = taskClient(async () => replies.shift());
  for (const [action, reason] of [
    [() => client.sync(), "unavailable"],
    [() => client.sync(), "invalid"],
    [() => client.get(randomUUID()), "invalid"],
    [() => client.sync(), "offline"],
    [() => client.change({ type: "stop" }), "busy"],
  ] as const) {
    await assert.rejects(
      action(),
      (error: unknown) => error instanceof TaskError && error.reason === reason,
    );
  }
});
