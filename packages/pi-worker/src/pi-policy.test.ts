import contract from "../../../internal/piworker/protocol.json";
import { expect, test } from "vitest";
import { compact, decide, fit, layers, planViews, type Measure, type Plan } from "./pi-policy";
import { routeAdvice, scheduleTool } from "./pi-schedule";

const plan: Plan = {
  goal: "ship",
  steps: [
    { text: "later", done: false },
    { text: "now", done: false, inProgress: true },
  ],
};
const frame = { protocol: contract.version, type: "policy", seq: 1 } as const;
const noMeasure: Measure = async () => {
  throw Error("unexpected measurement");
};

test("guidance only includes available capabilities and projects the active step", async () => {
  const args = {
    plan,
    web: false,
    fetch: false,
    delegate: false,
    child: false,
    memory: false,
    nextSteps: false,
  };
  const plain = await decide({ ...frame, op: "guidance", args }, noMeasure);
  expect(plain).toMatchObject({ instructions: "" });
  const enabled = await decide(
    { ...frame, op: "guidance", args: { ...args, web: true, delegate: true, child: true } },
    noMeasure,
  );
  expect(enabled).toMatchObject({ instructions: expect.not.stringContaining("fetch_content") });
  for (const cue of [
    "web_search",
    "delegated task",
    "collaborative",
    "relay that value verbatim",
    "configured role and its output rules",
  ])
    expect(enabled).toMatchObject({ instructions: expect.stringContaining(cue) });
  const views = planViews(plan);
  expect(views.map((v) => v.name)).toEqual(["full", "next", "goal", "omitted"]);
  expect(views[1]?.text).toContain('"next":"now"');
  expect(views[1]?.text).not.toContain("later");
  expect(planViews({ goal: "done", steps: [{ text: "finished", done: true }] })[1]?.text).toContain(
    '"allCompleted":true',
  );
});

test("only an eligible main turn gets the same proposal schema as the isolated router", async () => {
  const schedule = {
    reference: "2026-12-18T09:00:05+09:00",
    weekday: "Friday",
    timezone: "Asia/Tokyo",
  };
  const args = {
    plan,
    web: true,
    fetch: true,
    delegate: false,
    child: false,
    memory: false,
    nextSteps: false,
  };
  const tool = scheduleTool(schedule);
  expect(tool.schema).toEqual(routeAdvice(true).tool?.schema.properties.preview);
  expect(tool.description).toContain(schedule.timezone);
  expect(tool.description).toContain(schedule.reference);
  expect(tool.description.length).toBeLessThan(1024);
  const result = await decide(
    { ...frame, op: "guidance", args: { ...args, schedule, memory: true } },
    noMeasure,
  );
  expect(result).toMatchObject({
    schedule: tool,
    memory: { schema: { required: ["quote"], additionalProperties: false } },
    instructions: expect.stringContaining("propose_schedule"),
  });
  expect(result).toMatchObject({ instructions: expect.stringContaining("propose_memory") });
  const memoryOnly = await decide(
    { ...frame, op: "guidance", args: { ...args, memory: true } },
    noMeasure,
  );
  expect(memoryOnly).toMatchObject({
    instructions: expect.stringContaining("propose_memory"),
    schedule: undefined,
  });
  expect(memoryOnly).toMatchObject({
    instructions: expect.not.stringContaining("propose_schedule"),
  });
  const withNextSteps = await decide(
    { ...frame, op: "guidance", args: { ...args, memory: true, nextSteps: true } },
    noMeasure,
  );
  expect(withNextSteps).toMatchObject({
    memory: expect.any(Object),
    nextSteps: { schema: { required: ["steps"], additionalProperties: false } },
    instructions: expect.stringContaining("suggest_next_steps"),
  });
  const scheduleOnly = await decide(
    { ...frame, op: "guidance", args: { ...args, schedule } },
    noMeasure,
  );
  expect(scheduleOnly).toMatchObject({
    schedule: tool,
    memory: undefined,
    instructions: expect.not.stringContaining("propose_memory"),
  });
  for (const input of [args, { ...args, child: true, schedule, memory: true }]) {
    const other = await decide({ ...frame, op: "guidance", args: input }, noMeasure);
    expect(other).toMatchObject({ instructions: expect.not.stringContaining("propose_schedule") });
    expect(other).not.toHaveProperty("schedule", tool);
    expect(other).toMatchObject({ instructions: expect.not.stringContaining("propose_memory") });
    expect(other).toHaveProperty("memory", undefined);
  }
});

test("layers share headroom across files and preserve whole chronological notes", async () => {
  const args = {
    capacity: 1000,
    views: ["full", "next", "omitted"],
    files: [900, 80],
    memories: 4,
  };
  const result = await layers(args, async (query) => {
    const { view, files, notes } = query as {
      view: number;
      files: { bytes: number }[];
      notes: number[];
    };
    return (
      (view === 0 ? 800 : view === 1 ? 180 : 100) +
      files.reduce((n, f) => n + f.bytes, 0) +
      notes.reduce((n, i) => n + (i === 1 ? 500 : 110), 0)
    );
  });
  expect(result).toEqual({
    view: 1,
    files: [
      { index: 0, bytes: 225 },
      { index: 1, bytes: 80 },
    ],
    notes: [2, 0],
  });
  expect(await layers(args, async () => 1001)).toEqual({ overflow: true });
});

test("follow-ups drop a complete prefix before optional layers and keep the latest turn intact", async () => {
  const args = { capacity: 90, starts: [0, 2, 5, 7], views: 2 };
  const cost = async (query: object) => {
    const { view, start } = query as { view: number; start: number };
    expect(args.starts).toContain(start);
    return 142 - 10 * start - 15 * (view + 1);
  };
  expect(await fit(args, cost)).toEqual({ view: -1, start: 7 });
  expect(await fit({ ...args, capacity: 43 }, cost)).toEqual({ view: 1, start: 7 });
  expect(await fit({ ...args, capacity: 41 }, cost)).toEqual({ overflow: true });
});

test("compaction reuses a verified prefix, rolls it forward or marks a gap after a window reduction", async () => {
  const args = {
    capacity: 900,
    history: 12,
    omitted: 6,
    cached: 4,
    starts: [0, 2, 4, 6],
    window: 1800,
    output: 600,
    margin: 256,
  };
  expect(await compact({ ...args, omitted: 0 }, noMeasure)).toEqual({ action: "plain" });
  expect(await compact({ ...args, cached: 8 }, async () => 800)).toMatchObject({
    action: "reuse",
    start: 2,
  });
  const measure = (summaryCost: number) => async (query: object) => {
    const { action, start } = query as { action: string; start: number };
    if (action === "generate") return summaryCost;
    if (action === "reuse") return 890;
    return 800 - start * 100;
  };
  expect(await compact(args, measure(1000))).toMatchObject({
    action: "generate",
    reserve: 300,
    start: 2,
    maxOutput: 544,
    fallbackLabel: expect.stringContaining("2 intervening messages"),
  });
  const large = { ...args, window: 32768, output: 4096 };
  expect(await compact(large, measure(8700))).toMatchObject({
    action: "generate",
    maxOutput: 2048,
  });
  expect(await compact({ ...large, output: 512 }, measure(8700))).toMatchObject({ maxOutput: 512 });
  const tight = await compact(large, async (query) =>
    "action" in query && query.action === "reuse" ? args.capacity + 1 : measure(8700)(query),
  );
  expect(tight).toMatchObject({ action: "generate", start: 2 });
  expect(tight).not.toHaveProperty("fallbackLabel", expect.any(String));
  expect(await compact(args, measure(1600))).toMatchObject({
    action: "reuse",
    start: 0,
    label: expect.stringContaining("2 intervening messages"),
  });
  expect(await compact({ ...args, cached: 0 }, measure(1600))).toEqual({ action: "plain" });
});

test("only complete exact intent labels can suggest an action", async () => {
  for (const reply of ["send", "quote", "ask", "send.", "send\nquote", "SEND", ""]) {
    expect(
      await decide({ ...frame, op: "label", args: { reply: " " + reply + "\n" } }, noMeasure),
    ).toEqual({ label: ["send", "quote", "ask"].includes(reply) ? reply : "" });
  }
  const args = { window: 600, output: 1024, margin: 256 };
  expect(await decide({ ...frame, op: "intent", args }, async () => 400)).toMatchObject({
    maxOutput: 200,
  });
});

test("the same route schema is measured once for text and tool models", async () => {
  let schema: unknown;
  for (const native of [true, false]) {
    const args = { window: 2000, output: 1600, margin: 256, native };
    const measured: object[] = [];
    const result = (await decide({ ...frame, op: "schedule_intent", args }, async (probe) => {
      measured.push(probe);
      return 1000;
    })) as { instructions: string; tool?: { schema: unknown }; maxOutput: number };
    expect(measured).toHaveLength(1);
    expect(result).toEqual({ ...measured[0], maxOutput: 744 });
    if (native) {
      schema = result.tool?.schema;
      expect(schema).toMatchObject({
        additionalProperties: false,
        required: ["route"],
        properties: {
          route: { enum: ["chat", "web", "create", "manage", "clarify", "unsupported"] },
          preview: { additionalProperties: false, required: ["when", "action", "kind"] },
        },
      });
      expect(result.instructions).toContain("route_message");
    } else {
      expect(result.tool).toBeUndefined();
      expect(result.instructions.endsWith(JSON.stringify(schema))).toBe(true);
    }
  }
});

test("task planning counts a whole turn with the shortest necessary plan projection", async () => {
  const args = { window: 2000, output: 1024, margin: 256, turns: 3, plan };
  const chosen = await decide({ ...frame, op: "task", args }, async (query) => {
    const { view, count } = query as { view: string; count: number };
    return view === "full" ? 800 * count : 700 * count;
  });
  expect(chosen).toMatchObject({ count: 1, view: "next", maxOutput: 1024 });
  expect(await decide({ ...frame, op: "task", args }, async () => 10000)).toEqual({
    overflow: true,
  });
});

test("drafts cannot assign step IDs or invent, duplicate or misattribute evidence", async () => {
  const users = ["记住：用中文。仅回复 OK", "I prefer tea", "普通问题"];
  const raw = {
    goal: "finish",
    steps: [
      { text: "now", id: "forged" },
      { text: "new", inProgress: true },
    ],
    memories: [
      { turn: 1, quote: "tea" },
      { turn: 1, quote: "用中文" },
      { turn: 1, quote: "中文" },
      { turn: 0, quote: "tea" },
      { turn: 2, quote: "coffee" },
    ],
  };
  const result = await decide(
    {
      ...frame,
      op: "draft",
      args: { plan, users, reply: "```json\n" + JSON.stringify(raw) + "\n```" },
    },
    noMeasure,
  );
  expect(result).toEqual({
    goal: "finish",
    steps: [
      { text: "now", done: false, inProgress: true },
      { text: "new", done: false },
    ],
    notes: [{ turn: 1, quote: "用中文" }],
  });
  expect(
    await decide({ ...frame, op: "draft", args: { plan, users, reply: "[]" } }, noMeasure),
  ).toEqual({ invalid: true });
  expect(await decide({ ...frame, op: "memories", args: { users } }, noMeasure)).toEqual({
    notes: [
      { turn: 1, quote: "用中文" },
      { turn: 2, quote: "I prefer tea" },
    ],
  });
});

test("a shorter plan view retries the recent turn window", async () => {
  const args = { window: 2000, output: 1024, margin: 256, turns: 3, plan };
  const chosen = await decide({ ...frame, op: "task", args }, async (query) => {
    const { view, count } = query as { view: string; count: number };
    return view === "full" ? 1200 : 300 * count;
  });
  expect(chosen).toMatchObject({ view: "next", count: 2, userBytes: 3000, assistantBytes: 1500 });
});
