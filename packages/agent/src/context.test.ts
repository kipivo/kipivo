import assert from "node:assert/strict";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { test } from "vitest";
import { planCompaction } from "./context.js";

const system: AgentMessage = { role: "system", content: "system", timestamp: 0 };
function user(content: string): AgentMessage {
  return { role: "user", content, timestamp: 0 };
}

test("a large transcript is summarized in order without dropping its middle or splitting characters", async () => {
  const current = user("unchanged");
  const older = user("甲".repeat(5100) + "middle" + "乙".repeat(5100));
  const plan = planCompaction([system, older, current], 6144);
  assert.ok(plan);
  const requests: string[] = [];
  const messages = await plan.apply(async (text) => {
    requests.push(text);
    return "notes " + requests.length;
  });
  assert.ok(requests.length > 1);
  assert.ok(requests.slice(1).every((text, index) => text.includes("notes " + (index + 1))));
  const quoted = requests.join("");
  assert.ok(
    quoted.includes("middle") && !quoted.includes("unchanged") && !quoted.includes("\uFFFD"),
  );
  assert.equal(messages[0], system);
  assert.equal(messages.at(-1), current);
  assert.equal(messages.length, 3);
});

test("an aborted multi-part summary stops before the next call", async () => {
  const controller = new AbortController();
  const plan = planCompaction([system, user("甲".repeat(12000))], 6144, true);
  assert.ok(plan);
  let calls = 0;
  await assert.rejects(
    plan.apply(async () => {
      calls++;
      controller.abort();
      return "summary";
    }, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});
