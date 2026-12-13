import test from "node:test";
import assert from "node:assert/strict";
import { canCompare, chatTarget } from "../src/lib/bot-chat-model.ts";

const models = ["auto", "second"].map((name, i) => ({
  name,
  modelId: "model-" + i,
  origin: "https://provider.example",
  modelRevision: String(i).repeat(64),
}));

test("default, smart routing and a manual profile have distinct chat requests", () => {
  assert.deepEqual(chatTarget(models, "second", "").input, {});
  assert.deepEqual(chatTarget(models, "second", "auto").input, { autoRoute: true });
  const chat = chatTarget(models, "second", models[0].modelRevision);
  assert.equal(chat.model, models[0]);
  assert.deepEqual(chat.input, { modelProfile: "auto", modelRevision: models[0].modelRevision });
});

test("a missing default does not prevent explicit chat and a replaced profile cannot silently receive history", () => {
  assert.equal(chatTarget(models, "unconfigured", "").model, undefined);
  assert.equal(chatTarget(models, "unconfigured", models[1].modelRevision).model, models[1]);
  const changed = chatTarget(models, "second", "f".repeat(64));
  assert.equal(changed.stale, true);
  assert.equal(changed.model, undefined);
});

test("compare only equivalent consecutive manual questions answered by different profiles", () => {
  const a = { threadId: "thread", question: "Why?", projectIds: ["p"], answeredBy: "first" };
  const b = { ...a, smartSearch: false, answeredBy: "second" };
  assert.equal(canCompare(a, b), true);
  assert.equal(canCompare(undefined, b), false);
  for (const change of [
    { threadId: "other" },
    { question: "Why??" },
    { projectIds: [] },
    { projectIds: ["q"] },
    { projectIds: undefined },
    { search: "why" },
    { smartSearch: true },
    { attachmentDigest: "file" },
    { initiatedBy: "job" },
    { answeredBy: undefined },
  ]) {
    assert.equal(canCompare({ ...a, ...change }, b), false);
    assert.equal(canCompare(a, { ...b, ...change }), false);
  }
  assert.equal(canCompare(a, a), false);
});
