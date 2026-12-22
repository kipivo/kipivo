import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { openStore } from "./store.js";

test("removed tasks keep a bounded number of tombstones per owner", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kp-store-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const store = openStore(directory);
  try {
    const now = Date.now();
    const ids = Array.from({ length: 1030 }, () => randomUUID());
    for (const [index, id] of ids.entries()) {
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
    assert.equal(store.find("guest", ids[0]!), undefined);
    assert.equal(store.find("guest", ids[5]!), undefined);
    assert.equal(store.find("guest", ids[6]!), "removed");
    assert.equal(store.find("guest", ids.at(-1)!), "removed");
  } finally {
    store.close();
  }
});
