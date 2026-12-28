import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import { publishOutputs } from "./publish.js";

const names = ["Preview.app", "Preview.zip"] as const;
async function fixture(onTestFinished: TestContext["onTestFinished"]) {
  const root = await mkdtemp(join(tmpdir(), "kipivo-publish-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const stage = join(root, "stage");
  const destination = join(root, "dist");
  for (const [dir, version] of [
    [stage, "next"],
    [destination, "previous"],
  ] as const) {
    await mkdir(join(dir, names[0]), { recursive: true });
    await writeFile(join(dir, names[0], "version"), version);
    await writeFile(join(dir, names[1]), version);
  }
  return { stage, destination, names };
}

async function checkPair(dir: string, version: string) {
  assert.equal(await readFile(join(dir, names[0], "version"), "utf8"), version);
  assert.equal(await readFile(join(dir, names[1]), "utf8"), version);
}

test("a complete verified pair replaces only the matching outputs", async ({ onTestFinished }) => {
  const input = await fixture(onTestFinished);
  await writeFile(join(input.destination, "older.zip"), "older");
  await publishOutputs(input);
  await checkPair(input.destination, "next");
  assert.deepEqual((await readdir(input.destination)).sort(), [...names, "older.zip"].sort());
});

test("a missing second output restores the old pair and leaves no partial install", async ({
  onTestFinished,
}) => {
  const input = await fixture(onTestFinished);
  await rm(join(input.stage, names[1]));
  await assert.rejects(() => publishOutputs(input), { code: "ENOENT" });
  await checkPair(input.destination, "previous");
  assert.deepEqual((await readdir(input.destination)).sort(), names);
  await rm(join(input.destination, names[0]), { recursive: true });
  await assert.rejects(() => publishOutputs(input), { code: "ENOENT" });
  assert.deepEqual(await readdir(input.destination), [names[1]]);
});

test("an active or interrupted publication protects the last backup", async ({
  onTestFinished,
}) => {
  const input = await fixture(onTestFinished);
  const backup = join(input.destination, ".publishing");
  await mkdir(backup);
  await writeFile(join(backup, "sentinel"), "kept");
  await assert.rejects(() => publishOutputs(input), { code: "EEXIST" });
  await checkPair(input.destination, "previous");
  assert.equal(await readFile(join(backup, "sentinel"), "utf8"), "kept");
});

test("failure publishing the release manifest rolls back the app and ZIP together", async ({
  onTestFinished,
}) => {
  const input = await fixture(onTestFinished);
  const sidecar = "Preview.release.json";
  await writeFile(join(input.destination, sidecar), "previous");
  await assert.rejects(publishOutputs({ ...input, names: [...names, sidecar] }), {
    code: "ENOENT",
  });
  await checkPair(input.destination, "previous");
  assert.equal(await readFile(join(input.destination, sidecar), "utf8"), "previous");
  assert.deepEqual((await readdir(input.destination)).sort(), [...names, sidecar].sort());
});
