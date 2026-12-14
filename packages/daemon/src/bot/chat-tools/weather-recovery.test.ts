import assert from "node:assert/strict";
import test from "node:test";
import type { ToolCall } from "@earendil-works/pi-ai";
import { weatherRecovery } from "./weather-recovery.js";
import { call, testTools } from "./test-helpers.js";

test("an unresolved command allows one correction without giving access to other tools", async () => {
  const { tools } = testTools();
  const actual: ToolCall[] = [];
  const signal = AbortSignal.timeout(2000);
  const route = weatherRecovery(
    { tools, messages: [] },
    async (request) => {
      actual.push(request);
      return { text: "ok" };
    },
    "看下道县",
  );
  assert.equal(route.maxToolRounds, 1);
  assert.deepEqual(
    route.context.tools?.map((t) => t.name),
    ["get_weather"],
  );
  for (const denied of [
    call("get_weather", { location: "看下道县", days: 1 }),
    call("get_weather", { location: "到贤" }),
    call("get_weather", { location: "London" }),
    call("create_scheduled_task", { location: "道县" }),
    call("web_search", { location: "道县" }),
  ]) {
    assert.equal((await route.executeTool(denied, signal)).isError, true);
  }
  assert.equal(actual.length, 0);
  const corrected = call("get_weather", { location: "道县", days: 2 });
  await assert.rejects(route.executeTool(corrected, AbortSignal.abort()), { name: "AbortError" });
  assert.equal((await route.executeTool(corrected, signal)).text, "ok");
  assert.equal((await route.executeTool(corrected, signal)).isError, true);
  assert.deepEqual(actual, [corrected]);
});

test("a correction cannot silently drop administrative qualifiers", async () => {
  const { tools } = testTools();
  const route = weatherRecovery(
    { tools, messages: [] },
    async () => assert.fail("unexpected lookup"),
    "湖南省永州市道县",
  );
  const result = await route.executeTool(
    call("get_weather", { location: "道县" }),
    AbortSignal.timeout(1000),
  );
  assert.equal(result.isError, true);
});
