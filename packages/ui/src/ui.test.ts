import assert from "node:assert/strict";
import test from "node:test";
import { createTranslator } from "./i18n/index.js";
import { tokens } from "./tokens/index.js";

test("ui tokens and bilingual translator work without DOM dependencies", () => {
  assert.ok(tokens.color.accent.startsWith("#"));
  const en = createTranslator("en");
  const zh = createTranslator("zh-CN");
  assert.equal(en("common.approve"), "Approve");
  assert.equal(zh("common.approve"), "批准");
});
