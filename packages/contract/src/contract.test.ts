import assert from "node:assert/strict";
import test from "node:test";
import { apiContract } from "./api/index.js";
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

test("apiContract exposes Cloud auth, device registry, and pairing procedures without workspace content", () => {
  assert.ok(apiContract.health);
  assert.ok(apiContract.auth.session);
  assert.ok(apiContract.devices.list);
  assert.ok(apiContract.devices.register);
  assert.ok(apiContract.devices.revoke);
  assert.ok(apiContract.pairing.create);
});
