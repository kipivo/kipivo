import assert from "node:assert/strict";
import test from "node:test";
import { runBotSandbox } from "./bot-sandbox.js";

test("sandbox CLI keeps local snapshot inspection separate from remote preparation", async () => {
  for (const args of [
    ["prepare", "remote"],
    ["prepare", "local", "--confirm"],
    ["preview", "--root", "--paths"],
    ["probe", "remote", "--root", "."],
    ["preview", "--root", ".", "--confirm"],
  ]) {
    await assert.rejects(
      runBotSandbox(args, () => assert.fail()),
      /Usage:/,
    );
  }
});
