import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFinished, test } from "vitest";
import { openStore } from "./store.js";

const account = "a".repeat(64);

function seedTombstones(directory: string, ids: string[]) {
  // Create the real schema, then seed existing removals in one durable transaction.
  openStore(directory).close();
  using db = new DatabaseSync(join(directory, "queue.sqlite"));
  const insert = db.prepare("INSERT INTO jobs (owner, id) VALUES (?, ?)");
  db.exec("BEGIN");
  insert.run(account, ids[0]!);
  for (const id of ids) insert.run("guest", id);
  db.exec("COMMIT");
}

test("removed tasks keep a bounded number of tombstones per owner", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kp-store-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const limit = 1024;
  const ids = Array.from({ length: limit + 6 }, () => randomUUID());
  seedTombstones(directory, ids.slice(0, limit));
  const store = openStore(directory);
  try {
    assert.equal(store.find("guest", ids[0]!), "removed");
    const now = Date.now();
    for (const [index, id] of ids.slice(limit).entries()) {
      store.save({
        owner: "guest",
        task: {
          id,
          title: "Task",
          attempt: 1,
          project: "example",
          model: "model",
          createdAt: now + index,
          updatedAt: now + index,
          dueAt: null,
          status: "queued",
          activity: null,
          error: null,
        },
        root: "/tmp/example",
        identity: "identity",
        provider: "provider",
        goal: "Goal",
        answer: null,
      });
      store.remove("guest", id);
    }
    for (const id of ids.slice(0, -limit)) assert.equal(store.find("guest", id), undefined);
    for (const id of ids.slice(-limit)) assert.equal(store.find("guest", id), "removed");
    assert.equal(store.find(account, ids[0]!), "removed");
  } finally {
    store.close();
  }
});
