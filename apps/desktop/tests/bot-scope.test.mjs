import { test } from "node:test";
import assert from "node:assert/strict";
import {
  selectedFolders,
  taskFolder,
  resumeFolderSelection,
  restoreFolderSelection,
} from "../src/lib/bot-scope.ts";

const workspaceId = "ws_bot";
const bot = {
  workspaceId,
  folders: [
    { id: "docs", workspaceId, access: "read" },
    { id: "app", workspaceId, access: "write" },
    { id: "tools", workspaceId: "another", access: "write" },
  ],
};

test("Bots can start without folders", () => {
  assert.deepEqual(selectedFolders({ ...bot, folders: [] }), []);
});

test("search honors explicit empty and detached selections across bindings", () => {
  assert.deepEqual(
    selectedFolders(bot).map((f) => f.id),
    ["docs", "app"],
  );
  assert.deepEqual(
    selectedFolders(bot, ["app", "docs"]).map((f) => f.id),
    ["docs", "app"],
  );
  assert.deepEqual(selectedFolders(bot, []), []);
  assert.deepEqual(selectedFolders(bot, ["detached"]), []);
  assert.deepEqual(selectedFolders(bot, ["docs", "tools"]), [bot.folders[0]]);
});

test("conversion requires an explicit, still writable target in this Bot", () => {
  for (const id of ["", "tools", "docs", "removed"]) assert.equal(taskFolder(bot, id), undefined);
  assert.equal(taskFolder(bot, "app"), bot.folders[1]);
  assert.equal(taskFolder({ ...bot, folders: [] }, "app"), undefined);
});

test("restoring conversation context cannot expand detached or invalid selections", () => {
  assert.deepEqual(restoreFolderSelection(bot, '["app","removed","tools"]'), ["app"]);
  for (const bad of ["null", "[]", '["removed"]', '["app",1]', "not JSON"]) {
    assert.deepEqual(restoreFolderSelection(bot, bad), []);
  }
});

test("only a fresh conversation can default to every folder when preferences are missing", () => {
  const last = { threadId: "thread", projectIds: ["app", "tools", "removed"] };
  const resume = (turn, encoded = null) =>
    resumeFolderSelection(bot, encoded, "thread", turn, false);
  assert.deepEqual(resume(last), ["app"]);
  assert.deepEqual(resume(last, '["docs"]'), ["docs"]);
  assert.deepEqual(resume(last, "invalid"), []);
  for (const turn of [
    undefined,
    { ...last, threadId: "other" },
    { ...last, initiatedBy: "plan" },
    { ...last, projectIds: undefined },
    { ...last, projectIds: [] },
  ])
    assert.deepEqual(resume(turn), []);
  assert.deepEqual(resumeFolderSelection(bot, null, "thread", last, true), []);
  assert.deepEqual(resumeFolderSelection(bot, null, undefined, undefined, true), []);
  assert.equal(resumeFolderSelection(bot, null, undefined, undefined, false), undefined);
});
