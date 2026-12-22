import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { onTestFinished, test } from "vitest";
import { settings } from "./providers.js";
import { endpoint, stream } from "./test-support/server.js";

test("the isolated runner uses only the selected profile and rejects a mid-process provider change", async () => {
  const root = await mkdtemp(join(tmpdir(), "kipivo-runner-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  let requests = 0;
  let isolated = false;
  const config = await endpoint((_body, response, headers) => {
    requests++;
    isolated =
      headers.authorization === "Bearer fixture" &&
      !headers["openai-organization"] &&
      !headers["openai-project"] &&
      !headers["x-test"];
    stream(response, ["ok"]);
  });
  const [profile] = await settings(join(root, ".kipivo-dev"), {
    type: "save",
    name: "Example",
    ...config,
    apiKey: "fixture",
  });
  const runner = fileURLToPath(new URL("./runner.ts", import.meta.url));
  const loader = new URL("../../../scripts/workspace/typescript.mjs", import.meta.url).href;
  const args = ["--import", loader, runner, "readOnly", join(root, ".kipivo-dev")];
  const child = spawn(process.execPath, args, {
    cwd: root,
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      OPENAI_ORG_ID: "other",
      OPENAI_PROJECT_ID: "other",
      OPENAI_CUSTOM_HEADERS: "X-Test: other",
      OPENAI_LOG: "debug",
      OPENAI_API_KEY: "other",
    },
  });
  onTestFinished(() => {
    child.kill();
  });
  const exit = once(child, "exit");
  const records = createInterface({ input: child.stdout });
  function ask(id: number, provider: string) {
    child.stdin.write(JSON.stringify({ id, provider, type: "prompt", text: "example" }) + "\n");
  }
  ask(1, profile!.id);
  const types: string[] = [];
  for await (const line of records) {
    const event = JSON.parse(line);
    types.push(event.type);
    if (event.type !== "done") continue;
    if (event.id === 1) {
      assert.equal(event.error, undefined);
      ask(2, "different");
    } else {
      assert.equal(event.error, "KIPIVO_FAILED");
      child.stdin.end();
    }
  }
  assert.equal((await exit)[0], 0);
  assert.equal(requests, 1);
  assert.equal(isolated, true);
  assert.deepEqual(types, ["message", "usage", "done", "done"]);
});
