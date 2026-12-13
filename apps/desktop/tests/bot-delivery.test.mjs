import test from "node:test";
import assert from "node:assert/strict";
import { createBotDelivery } from "../src/lib/bot-delivery.ts";

function storage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}
const question = {
  workspaceId: "ws",
  botId: "bot",
  threadId: "thread",
  question: "private prompt",
  projectIds: ["a", "b"],
  modelProfile: "chat",
  modelRevision: "a".repeat(64),
  attachments: [{ kind: "document", name: "note.txt", text: "private attachment" }],
};
const contextDigest = "c".repeat(64);
const key = "account.bot.thread";

test("a reviewed retry keeps the digest and request across reloads without persisting the body", async () => {
  const store = storage();
  const first = await createBotDelivery(store).prepare(key, { ...question, contextDigest });
  assert.doesNotMatch(store.getItem(key), /private|note\.txt/);
  const delivery = createBotDelivery(store);
  assert.deepEqual(await delivery.prepare(key, question), first);
  assert.deepEqual(await delivery.prepare(key, { ...question, contextDigest }), first);
  assert.notEqual(
    (await delivery.prepare("other.bot.thread", question)).requestId,
    first.requestId,
  );
  delivery.clear(key, "unrelated");
  assert.deepEqual(await delivery.prepare(key, question), first);
  delivery.clear(key, first.requestId);
  assert.equal(store.getItem(key), null);
  const next = await delivery.prepare(key, question);
  assert.notEqual(next.requestId, first.requestId);
  assert.equal(next.contextDigest, undefined);
});

test("editing a reviewed retry or receiving a conflict requires a new preview", async () => {
  const store = storage();
  const delivery = createBotDelivery(store);
  const first = await delivery.prepare(key, { ...question, contextDigest });
  for (const edit of [
    { question: "changed" },
    { projectIds: [] },
    { modelRevision: "b".repeat(64) },
    { modelProfile: "other" },
    { autoRoute: true },
    { smartSearch: true },
    { search: "term" },
    { attachments: [{ kind: "document", name: "note.txt", text: "changed" }] },
  ]) {
    assert.equal(await delivery.prepare(key, { ...question, ...edit }), undefined);
  }
  delivery.stale(key, first.requestId);
  const resumed = createBotDelivery(store);
  assert.equal(await resumed.prepare(key, question), undefined);
  const next = await resumed.prepare(key, { ...question, contextDigest: "d".repeat(64) });
  assert.notEqual(next.requestId, first.requestId);
  assert.deepEqual(await resumed.prepare(key, question), next);
});

test("plain retries work without storage and an intentional edit is a new request", async () => {
  const delivery = createBotDelivery();
  const first = await delivery.prepare(key, question);
  const retry = await delivery.prepare(key, { ...question, smartSearch: false });
  assert.equal(retry.requestId, first.requestId);
  assert.notEqual(
    (await delivery.prepare(key, { ...question, question: "changed" })).requestId,
    first.requestId,
  );
});
