import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewableLinks, reviewRequest } from "../src/lib/bot-handoff.ts";
test("review shares only the selected excerpt in a new pinned read-only chat", () => {
  const bot = { id: "b", workspaceId: "w", modelProfile: "check", folders: [{ id: "private" }] };
  const model = { name: "check", modelRevision: "revision", origin: "private" };
  assert.deepEqual(reviewRequest(bot, model, "id", " excerpt "), {
    workspaceId: "w",
    botId: "b",
    question: "excerpt",
    projectIds: [],
    requestId: "id",
    modelProfile: "check",
    modelRevision: "revision",
  });
  assert.throws(() => reviewRequest({ ...bot, disabled: true }, model, "id", "x"));
  assert.throws(() => reviewRequest(bot, { ...model, name: "other" }, "id", "x"));
  assert.throws(() => reviewRequest(bot, model, "id", "x".repeat(8001)));
});
test("link picker avoids credentials, queries, fragments and other schemes", () => {
  assert.deepEqual(
    reviewableLinks(
      "[Read](https://example.org/docs) https://example.org/docs. https://a:b@example.org/ https://x.org/?q=a https://x.org/#x file:///local http://example.org",
    ),
    ["https://example.org/docs"],
  );
});
