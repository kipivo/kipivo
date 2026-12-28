import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import { checkSkillLinks } from "./skills.js";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "kipivo-skills-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "references"));
  writeFileSync(join(dir, "SKILL.md"), "[Start](./references/start.md#usage)");
  writeFileSync(join(dir, "references/start.md"), "[More](details.md)");
  writeFileSync(join(dir, "references/details.md"), "[Back](start.md) [Entry](../SKILL.md)");
  return dir;
}

test("skill guides resolve links relative to each file and support cycles", (t) => {
  const dir = fixture(t);
  checkSkillLinks(dir);
  writeFileSync(join(dir, "references/details.md"), "[Missing](../missing.md#usage)");
  assert.throws(() => checkSkillLinks(dir), /details\.md.*missing\.md/);
});

test("a group of guides must be reachable from the skill entry point", (t) => {
  const dir = fixture(t);
  writeFileSync(join(dir, "SKILL.md"), "[External](https://example.test) [Local](#usage)");
  assert.throws(() => checkSkillLinks(dir), /unreachable.*\.md/i);
});
