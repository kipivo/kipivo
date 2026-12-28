import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "vitest";
import { developmentEnv } from "./run.js";

test("development defaults to an isolated profile without overriding a caller's environment", () => {
  const home = join("home", "user with spaces");
  const env = { KIPIVO_DATA_DIR: "  ", PATH: "tools" };
  assert.deepEqual(developmentEnv(env, home), {
    KIPIVO_DATA_DIR: join(home, ".kipivo", "cli-dev"),
    PATH: env.PATH,
  });
  assert.equal(env.KIPIVO_DATA_DIR, "  ");
  const profile = join(home, "custom profile");
  assert.equal(developmentEnv({ KIPIVO_DATA_DIR: profile }, home).KIPIVO_DATA_DIR, profile);
});
