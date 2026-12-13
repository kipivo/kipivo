import assert from "node:assert/strict";
import test from "node:test";
import { BotChatRequests } from "./bot-chat-requests.js";

test("close aborts pending requests and waits for their cleanup", async () => {
  const finished = Promise.withResolvers<void>();
  let stopped = false;
  const registry = new BotChatRequests({
    ask: async (_input, _progress, signal) => {
      signal!.addEventListener("abort", () => {
        stopped = true;
      });
      await finished.promise;
      throw new Error("cancelled");
    },
  });
  const request = {
    workspaceId: "ws",
    botId: "bot",
    requestId: "req",
    question: "fixture",
  } as Parameters<BotChatRequests["ask"]>[0];
  const pending = assert.rejects(registry.ask(request), /cancelled/);
  let drained = false;
  const close = registry.close().then(() => {
    drained = true;
  });
  await assert.rejects(registry.ask(request), /BOT_CHAT_STOPPED/);
  assert.equal(stopped, true);
  assert.equal(drained, false);
  finished.resolve();
  await Promise.all([close, pending]);
  assert.equal(registry.progress(request), null);
});
