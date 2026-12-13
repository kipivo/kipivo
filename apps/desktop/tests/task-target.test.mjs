import assert from "node:assert/strict";
import test from "node:test";
import {
  canSteerRun,
  composerModels,
  resolveModel,
  resolveProject,
} from "../src/lib/task-target.ts";

test("task dispatch requires an unambiguous project in the active workspace", () => {
  const first = { id: "first", workspaceId: "a" };
  const second = { id: "second", workspaceId: "a" };
  assert.equal(resolveProject([], "a"), undefined);
  assert.equal(resolveProject([first], "a"), first);
  assert.equal(resolveProject([first, second], "a"), undefined);
  assert.equal(resolveProject([first, second], "a", "second"), second);
  assert.equal(resolveProject([first], "a", "second"), undefined);
  assert.equal(resolveProject([second], "b", "second"), undefined);
});

test("composer uses configured profile names and keeps automatic selection unpinned", () => {
  const profile = {
    name: "local",
    provider: "openai-compatible",
    modelId: "custom-model",
    hasApiKey: true,
  };
  const models = composerModels([{ ...profile, name: "missing", hasApiKey: false }, profile]);
  assert.deepEqual(
    models.map((m) => m.id),
    ["local"],
  );
  for (const mode of ["pinned", "fallback"]) {
    assert.deepEqual(resolveModel(mode, "local", models), {
      modelSelectionMode: mode,
      modelProfile: "local",
    });
    assert.equal(resolveModel(mode, "auto", models), null);
    assert.equal(resolveModel(mode, "missing", models), null);
  }
  assert.deepEqual(resolveModel("auto", "local", models), { modelSelectionMode: "auto" });
  assert.equal(resolveModel("auto", "", []), null);
});

test("only active harness sessions can receive live directives", () => {
  assert.equal(canSteerRun(undefined), false);
  assert.equal(canSteerRun({ status: "running", harnessState: "finished" }), false);
  assert.equal(canSteerRun({ status: "succeeded", harnessState: "finished" }), false);
  assert.equal(canSteerRun({ status: "cancelling", harnessState: "running" }), false);
  for (const status of ["running", "awaiting_approval"]) {
    assert.equal(canSteerRun({ status, harnessState: "running" }), true);
  }
});

test("pinning a task model rejects a replacement under an unchanged profile name", () => {
  const current = composerModels([
    { name: "profile", hasApiKey: true, provider: "local", modelId: "new", modelRevision: "r2" },
  ]);
  assert.equal(resolveModel("pinned", "r1", current), null);
  assert.equal(resolveModel("pinned", "r2", current).modelProfile, "profile");
});
