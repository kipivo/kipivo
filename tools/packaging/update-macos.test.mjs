import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkSnapshot, swap } from "./update-macos.mjs";
test("desktop upgrades preserve the old app and roll back a failed post-install check", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kipivo-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (n) => join(root, n);
  const [current, next, previous] = ["current", "new", "previous"].map(path);
  mkdirSync(current);
  mkdirSync(next);
  writeFileSync(join(current, "old"), "1");
  assert.throws(
    () =>
      swap(current, next, previous, () => {
        throw Error("integrity");
      }),
    /integrity/,
  );
  assert.ok(existsSync(join(current, "old")));
  assert.ok(existsSync(next));
  swap(current, next, previous, () => {});
  assert.ok(existsSync(join(previous, "old")));
  assert.ok(!existsSync(join(current, "old")));
  assert.throws(() => swap(current, previous, previous, () => {}), /layout/);
  writeFileSync(path("core.db"), "demo");
  writeFileSync(
    path("backup-manifest.json"),
    JSON.stringify({ formatVersion: 1, backupFileName: "core.db", dbSha256: "invalid" }),
  );
  assert.throws(() => checkSnapshot(path("core.db")), /manifest/);
});
