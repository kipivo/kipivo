import { expect, test } from "vitest";
import { chooseSkill, expandPrompt, resource } from "./pi-resources";

const report = {
  name: "report",
  description: "Weekly summary",
  enabled: true,
  automatic: true,
  template: false,
  triggers: ["周报"],
};

test("skill selection keeps manual and scheduled permissions separate", () => {
  const entries = [
    report,
    { ...report, name: "report-2", automatic: false },
    { ...report, name: "draft", template: true, automatic: false },
    { ...report, name: "hidden", enabled: false },
  ];
  const pick = (text: string, scheduled = false) => chooseSkill({ text, entries, scheduled });
  expect(pick("生成周报")).toEqual({ action: "automatic", index: 0 });
  expect(pick("生成周报", true)).toEqual({ action: "none" });
  expect(pick("/skill:report-2 周报", true)).toEqual({ action: "manual", index: 1 });
  expect(pick("/draft hello")).toEqual({ action: "manual", index: 2 });
  expect(pick("/hidden")).toEqual({ action: "unavailable" });
  expect(pick("/skill:draft hello")).toEqual({ action: "unavailable" });
  expect(pick("/unknown", true)).toEqual({ action: "unavailable" });
  expect(pick("/unknown")).toEqual({ action: "none" });
  expect(
    chooseSkill({
      text: "周报",
      entries: [report, { ...report, name: "other" }],
      scheduled: false,
    }),
  ).toEqual({ action: "ambiguous" });
});

test("template expansion is single pass and bounded by bytes and placeholder count", () => {
  const body = ["$1", "$2", "$ARGUMENTS", "$" + "{@:2:1}", "$" + "{4:-default}"].join("|");
  expect(expandPrompt(body, `"a b" '$1' c`)).toEqual({ request: "a b|$1|a b $1 c|$1|default" });
  expect(expandPrompt("$1".repeat(1025), "x")).toEqual({ invalid: true });
  expect(expandPrompt("$@ $@", "字".repeat(24000))).toEqual({ invalid: true });
  expect(expandPrompt("$9", "")).toEqual({ invalid: true });
});

test("supporting files must have an exact mention in the skill body", () => {
  const args = {
    name: "test",
    body: "[details](./references/a+b.md) and `templates/run.txt`. references/note.md.bak",
    args: "references/hidden.md",
    template: false,
    paths: [
      "SKILL.md",
      "references/a+b.md",
      "templates/run.txt",
      "references/note.md",
      "references/hidden.md",
    ],
  };
  expect(resource({ op: "expand", args })).toMatchObject({
    references: [1, 2],
    request: "references/hidden.md",
  });
});

test("a quote uses only sizes and marks a partial or omitted source", () => {
  const pick = (lines: number[], more = false) =>
    resource({ op: "reference", args: { lines, more, maxBytes: 200, maxLines: 2 } });
  expect(pick([100, 120, 20])).toMatchObject({
    bytes: [100, 100],
    header: expect.stringContaining("已截取"),
  });
  expect(pick([160, 10])).toMatchObject({
    bytes: [160],
    header: expect.stringContaining("已截取"),
  });
  expect(pick([40], true)).toMatchObject({
    bytes: [40],
    header: expect.stringContaining("已截取"),
  });
  expect(pick([40])).toMatchObject({ bytes: [40], header: expect.not.stringContaining("已截取") });
});
