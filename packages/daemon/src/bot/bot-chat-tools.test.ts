import assert from "node:assert/strict";
import test from "node:test";
import { createBotChatTools } from "./bot-chat-tools.js";
import { baseContext, call, testTools } from "./chat-tools/test-helpers.js";

test("malformed and unknown calls fail before contacting a provider, errors are redacted", async () => {
  let requests = 0;
  const { execute } = testTools({
    fetchImpl: async () => {
      requests++;
      throw new Error("TOKEN=example-private-value");
    },
  });
  const signal = AbortSignal.timeout(2000);
  const weather = call("get_weather", { location: "Tokyo" });
  for (const invalid of [
    call("unknown"),
    call("get_weather"),
    { ...weather, argumentsError: "invalid" },
  ]) {
    assert.equal((await execute(invalid, signal)).isError, true);
  }
  assert.equal(requests, 0);
  const failed = await execute(weather, signal);
  assert.equal(requests, 1);
  assert.equal(failed.isError, true);
  assert.match(failed.text, /REDACTED/);
  assert.doesNotMatch(failed.text, /example-private-value/);
});

test("disabled chat tools leave no definitions, guidance or shortcuts", async () => {
  const catalog = createBotChatTools();
  const signal = AbortSignal.timeout(2000);
  assert.deepEqual(catalog.tools, []);
  assert.deepEqual(catalog.guidance, []);
  assert.equal(await catalog.answerShortcut("现在几点了", signal), undefined);
  assert.equal(await catalog.answerShortcut("CNY/USD", signal), undefined);
  assert.equal((await catalog.execute(call("get_current_time"), signal)).isError, true);
});

test("extensions cannot shadow a built-in tool", () => {
  const existing = testTools().tools.find((t) => t.name === "get_weather")!;
  assert.throws(
    () =>
      createBotChatTools(baseContext(), {
        tools: [existing],
        execute: async () => ({ text: "shadow" }),
      }),
    /PI_INVALID_TOOL/,
  );
});

test("cancelled requests never reach a provider through either path", async () => {
  let calls = 0;
  const catalog = testTools({
    fetchImpl: async () => {
      calls++;
      return Response.error();
    },
  });
  const signal = AbortSignal.abort();
  await assert.rejects(catalog.answerShortcut("北京天气", signal), { name: "AbortError" });
  await assert.rejects(catalog.execute(call("get_weather", { location: "北京" }), signal), {
    name: "AbortError",
  });
  assert.equal(calls, 0);
});
