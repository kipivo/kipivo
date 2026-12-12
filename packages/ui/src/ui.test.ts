import assert from "node:assert/strict";
import test from "node:test";
import { tokens } from "./tokens/index.js";

test("ui tokens work without DOM dependencies", () => {
  assert.ok(tokens.color.accent.startsWith("#"));
});
