import assert from "node:assert/strict";
import test from "node:test";
import { coreContract } from "./core/index.js";

test("coreContract exposes all Phase 1 local daemon procedures", () => {
  assert.ok(coreContract.health);
  assert.ok(coreContract.hello);
  assert.ok(coreContract.workspaces.create);
  assert.ok(coreContract.projects.register);
  assert.ok(coreContract.commands.execute);
  assert.ok(coreContract.events.list);
  assert.ok(coreContract.search.query);
  assert.ok(coreContract.skills.list);
  assert.ok(coreContract.pty.snapshot);
  assert.ok(coreContract.daemon.shutdown);
});
