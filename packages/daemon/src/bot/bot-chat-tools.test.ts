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
  assert.deepEqual(await catalog.answerShortcut("现在几点了", signal), { kind: "miss" });
  assert.deepEqual(await catalog.answerShortcut("CNY/USD", signal), { kind: "miss" });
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

test("shortcuts distinguish a miss, answer, clarification, missing entity and service failure", async () => {
  const signal = AbortSignal.timeout(2000);
  const requests: string[] = [];
  const { answerShortcut } = testTools({
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      requests.push(url.hostname);
      if (url.hostname === "photon.komoot.io") return Response.json({ features: [] });
      switch (url.searchParams.get("name")) {
        case "Madrid":
          return new Response(null, { status: 503 });
        case "Springfield":
          return Response.json({
            results: [
              { name: "Springfield", admin1: "Illinois", latitude: 39.8, longitude: -89.6 },
              { name: "Springfield", admin1: "Missouri", latitude: 37.2, longitude: -93.3 },
            ],
          });
        default:
          return Response.json({});
      }
    },
  });
  assert.equal((await answerShortcut("帮我瞅瞅道县的天气", signal)).kind, "miss");
  assert.equal((await answerShortcut("现在几点", signal)).kind, "answered");
  assert.equal(requests.length, 0);
  assert.equal((await answerShortcut("/weather Springfield", signal)).kind, "clarify");
  assert.equal((await answerShortcut("/weather Madrid", signal)).kind, "service_error");
  assert.deepEqual(await answerShortcut("/weather Nowhere", signal), {
    kind: "not_found",
    location: "Nowhere",
  });
  assert.deepEqual(requests, [
    "geocoding-api.open-meteo.com",
    "geocoding-api.open-meteo.com",
    "geocoding-api.open-meteo.com",
    "photon.komoot.io",
  ]);
});

test("duplicate successful and failed reads are coalesced within a turn only", async () => {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    return url.hostname === "api.frankfurter.dev"
      ? Response.json({ base: "CNY", quote: "USD", date: "2026-12-11", rate: 0.14 })
      : new Response(null, { status: 503 });
  };
  for (let i = 1; i <= 2; i++) {
    const { invoke } = testTools({ fetchImpl });
    const pair = await Promise.all(
      ["CNY", "rmb"].map((base) => invoke("get_exchange_rate", { base, quote: "USD" })),
    );
    assert.equal(pair[0]?.isError, undefined);
    assert.deepEqual(pair[0], pair[1]);
    assert.equal((await invoke("get_weather", { location: "Madrid" })).isError, true);
    assert.equal((await invoke("get_weather", { location: "madrid", days: 3 })).isError, true);
    assert.equal(requests.length, i * 2);
  }
});
