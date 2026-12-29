import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { stageHost } from "./release-inputs.js";

test("the release Go package shares source paths but has no development embeds or test files", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "kipivo-release-inputs-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const desktop = join(root, "apps", "desktop");
  await mkdir(join(desktop, "embed/app"), { recursive: true });
  await mkdir(join(root, "internal"));
  await mkdir(join(root, "locales/en"), { recursive: true });
  await writeFile(join(root, "locales/embed.go"), "package locales");
  await writeFile(join(root, "locales/en/native.json"), "{}");
  for (const name of ["go.mod", "go.sum"]) await writeFile(join(root, name), name);
  await writeFile(join(desktop, "main.go"), "package main");
  await writeFile(join(desktop, "main_test.go"), "package main");
  await writeFile(join(desktop, "embed/app/index.html"), "development");
  const stage = join(root, "build");
  const host = await stageHost(stage, desktop);
  assert.equal(await readFile(join(stage, "locales/embed.go"), "utf8"), "package locales");
  assert.equal(await readFile(join(stage, "locales/en/native.json"), "utf8"), "{}");
  assert.deepEqual(await readdir(host), ["main.go"]);
  assert.equal(await readFile(join(host, "main.go"), "utf8"), "package main");
  await mkdir(join(host, "embed/app"), { recursive: true });
  await writeFile(join(host, "embed/app/index.html"), "release");
  assert.equal(await readFile(join(desktop, "embed/app/index.html"), "utf8"), "development");
});
