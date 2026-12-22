import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import rules from "../../../apps/desktop/contracts/rules.json" with { type: "json" };
import { workspaceOperations } from "./pi-workspace.mjs";

// Pi supplies these factories at extension load time.
vi.mock("@earendil-works/pi-coding-agent", () => ({}));

async function project({ onTestFinished }) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kipivo-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "project");
  await mkdir(root);
  return { root, outside: join(dir, "outside"), operations: workspaceOperations(root) };
}

test("Pi can create and update a regular project file", async (context) => {
  const { root, operations } = await project(context);
  const sub = join(root, "src", "nested");
  const path = join(sub, "example.txt");
  await operations.mkdir(sub);
  await operations.writeFile(path, "first");
  await operations.access(path);
  assert.equal((await operations.readFile(path)).toString(), "first");
  await operations.writeFile(path, "second");
  assert.equal(await readFile(path, "utf8"), "second");
});

test("Pi refuses paths outside the project, metadata, and linked files or directories", async (context) => {
  const { root, outside, operations } = await project(context);
  await mkdir(outside);
  const file = join(outside, "file");
  await writeFile(file, "original");
  const linked = join(root, "linked");
  const hard = join(root, "hard");
  await symlink(outside, linked, "junction");
  await link(file, hard);
  await assert.rejects(operations.mkdir(join(linked, "sub")));
  await assert.rejects(operations.mkdir(join(root, "..", "other")));
  for (const path of [
    root,
    file,
    ...rules.sensitivePaths.blockedNames.map((name) => join(root, name)),
    ...rules.sensitivePaths.blockedEnvExamples.map((name) => join(root, name)),
    ...rules.sensitivePaths.blockedExtensions.map((ext) => join(root, `sample.${ext}`)),
    join(root, ".kipivo-dev", "providers.json"),
    hard,
    join(linked, "file"),
  ]) {
    await assert.rejects(operations.writeFile(path, "changed"));
  }
  if (process.platform !== "win32") {
    const soft = join(root, "soft");
    await symlink(file, soft);
    await assert.rejects(operations.writeFile(soft, "changed"));
  }
  assert.equal(await readFile(file, "utf8"), "original");
});
