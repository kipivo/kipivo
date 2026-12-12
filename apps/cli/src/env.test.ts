import assert from "node:assert/strict";
import test from "node:test";
import { EnvError } from "@voidmix/env";
import { loadLoginEnv, runnerBinaryFromEnv, stateDirectoryFromEnv } from "./env.js";

test("login flags override environment defaults before validation", (t) => {
  for (const key of [
    "KIPIVO_WEB_ORIGIN",
    "KIPIVO_API_URL",
    "KIPIVO_RUNNER_BIN",
    "KIPIVO_STATE_DIR",
  ]) {
    const prior = process.env[key];
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  process.env.KIPIVO_WEB_ORIGIN = "https://web.example.org/";
  process.env.KIPIVO_API_URL = "invalid-private-marker";
  process.env.KIPIVO_RUNNER_BIN = " /tmp/kipivod ";
  process.env.KIPIVO_STATE_DIR = "/tmp/kipivo-test";
  assert.equal(stateDirectoryFromEnv(), "/tmp/kipivo-test");
  process.env.KIPIVO_STATE_DIR = "../other";
  assert.throws(() => stateDirectoryFromEnv(), EnvError);
  assert.equal(runnerBinaryFromEnv(), "/tmp/kipivod");
  assert.throws(
    () => loadLoginEnv({}),
    (error) =>
      error instanceof EnvError &&
      error.message.includes("KIPIVO_API_URL") &&
      !error.message.includes("private-marker"),
  );
  const login = loadLoginEnv({ apiUrl: "http://localhost:3001/" });
  assert.equal(login.KIPIVO_WEB_ORIGIN, "https://web.example.org");
  assert.equal(login.KIPIVO_API_URL, "http://localhost:3001");
  process.env.KIPIVO_API_URL = " ";
  assert.equal(loadLoginEnv({}).KIPIVO_API_URL, "https://api.kipivo.com");
});
