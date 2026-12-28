import assert from "node:assert/strict";
import { test } from "vitest";
import { assertHelperVersion } from "./artifacts.js";
import { helperVersions } from "./release.js";

const { "kipivo-core": core } = helperVersions;

test("helper versions match the pinned first line", () => {
  assertHelperVersion("kipivo-core", `kipivo-core ${core}`);
  for (const [helper, output] of [
    ["kipivo-core", `unrelated\nkipivo-core ${core}`],
    ["kipivo-agent", `kipivo-agent 0.2.0`],
    ["other", ""],
  ] as const)
    assert.throws(() => assertHelperVersion(helper, output), /Unexpected runtime version/);
});
