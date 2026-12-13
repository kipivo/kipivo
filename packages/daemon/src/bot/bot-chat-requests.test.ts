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

test("preview reads wake on changed content, time out, and end with their own request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const finish = Promise.withResolvers<never>();
  let publish!: (text: string) => void;
  const registry = new BotChatRequests({
    ask: async (_input, progress) => {
      publish = progress!;
      return finish.promise;
    },
  });
  const request = { workspaceId: "ws", botId: "bot", requestId: "req", question: "test" };
  const asking = assert.rejects(registry.ask(request, true), /done/);
  const first = registry.progress({ ...request, afterLength: 0 });
  assert.ok(first instanceof Promise);
  publish("一");
  assert.equal(await first, "一");
  assert.equal(registry.progress({ ...request, afterLength: 0 }), "一");
  const cursor = { ...request, afterLength: 1 };
  const stalled = registry.progress(cursor);
  publish("一");
  t.mock.timers.tick(2000);
  assert.equal(await stalled, "一");
  const last = registry.progress(cursor);
  finish.reject(new Error("done"));
  await asking;
  assert.equal(await last, null);
});
