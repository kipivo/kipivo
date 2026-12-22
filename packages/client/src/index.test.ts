import assert from "node:assert/strict";
import { test } from "vitest";
import { greet } from "./index.js";

test("greets the supplied name without surrounding spaces", () => {
  assert.equal(greet("  Ada  "), "Hello, Ada!");
});

test("uses the project name for blank input", () => {
  assert.equal(greet("  "), "Hello, Kipivo!");
});
