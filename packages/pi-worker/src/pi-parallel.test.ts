import { expect, test } from "vitest";
import { schedule, toolGroups, type Work } from "./pi-parallel";

test("reads overlap while writes and unknown tools remain barriers", () => {
  const names = [
    "web_search",
    "fetch_content",
    "plugin_any",
    "mcp_other",
    "read_skill_a",
    "delegate_bot_a",
    "delegate_bot_b",
    ...Array<string>(5).fill("web_search"),
  ];
  const chunks = toolGroups(names.map((name) => ({ name })));
  expect(chunks.map((g) => g.length)).toEqual([2, 1, 1, 1, 2, 4, 1]);
  expect(chunks.flat().map((t) => t.name)).toEqual(names);
});

const args: Work = {
  mode: "plan",
  count: 2,
  prompt: "review",
  plan: {
    goal: "research",
    steps: [
      { text: "initial", done: true },
      { text: "翻译报告", done: false, dependsOn: [1] },
      { text: "review", done: false },
      { text: "merge", done: false, dependsOn: [2, 3] },
      { text: "brief", done: false, dependsOn: [4] },
    ],
  },
};
test("schedule follows declared dependencies and excludes completed steps", () => {
  const { waves } = schedule(args);
  expect(waves.map((g) => g.map((j) => [j.step, j.target, j.needs]))).toEqual([
    [
      [2, 1, []],
      [3, 0, []],
    ],
    [[4, 0, [2, 3]]],
    [[5, 0, [4]]],
  ]);
  expect(() =>
    schedule({
      ...args,
      plan: { goal: "invalid", steps: [{ text: "cycle", done: false, dependsOn: [1] }] },
    }),
  ).toThrow();
});
test("compare and assistance never send sibling output without synthesis", () => {
  expect(schedule({ ...args, mode: "compare", count: 4 }).waves.map((w) => w.length)).toEqual([4]);
  expect(schedule({ ...args, mode: "synthesize", count: 3 }).waves[1]).toMatchObject([
    { target: 0, kind: "synthesis", needs: [1, 2, 3] },
  ]);
  expect(schedule({ ...args, mode: "assist" }).waves[0]?.map((j) => [j.kind, j.needs])).toEqual([
    ["answer", []],
    ["assistant", []],
  ]);
  for (const [prompt, index] of [
    ["总结这份周报", 1],
    ["Translate this", 1],
    ["写一个调度器", 0],
    ["翻译" + "x".repeat(1300), 0],
  ] as const) {
    expect(schedule({ ...args, mode: "route", prompt }).waves[0]?.[0]?.target).toBe(index);
  }
});

test("only synthesis can proceed with partial predecessor results", () => {
  const join = schedule({ ...args, mode: "synthesize", count: 3 }).waves[1]![0]!;
  expect(join.minResults).toBe(1);
  const jobs = schedule(args).waves.flat();
  expect(jobs.map((job) => job.minResults)).toEqual([0, 0, 2, 1]);
});
