import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { parseCleanArgs, planCleanTargets, runClean } from "./clean.js";

test("the default cleanup removes Docs and local Cargo outputs, preserving inputs and downloads", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-default-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const keep = [
    "apps/docs/content",
    "apps/docs/node_modules",
    "apps/desktop/.cache/downloads",
    "crates/cli/.cache/downloads",
    ".cache/playwright",
    "node_modules",
    "crates/core/src",
  ];
  for (const dir of [...keep, "apps/docs/.output/server", "target/debug", "target/release"]) {
    mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, dir, "fixture"), "keep or remove");
  }
  for (const args of [["--dry-run"], ["--", "--dry-run"], ["--all", "--dry-run"]]) {
    const plan = await runClean({ root, ...parseCleanArgs(args) });
    assert.deepEqual(
      plan.remove.map((item) => item.path),
      ["apps/docs/.output", "target"],
    );
    assert(existsSync(path.join(root, "apps/docs/.output/server/fixture")));
    assert(existsSync(path.join(root, "target/debug/fixture")));
  }
  await runClean({ root });
  assert(!existsSync(path.join(root, "target")));
  assert(!existsSync(path.join(root, "apps/docs/.output")));
  for (const dir of keep) assert(existsSync(path.join(root, dir, "fixture")), dir);
  assert.deepEqual(await runClean({ root }), { remove: [], skipped: [] });
});

test("Rust is independently selectable and can be excluded from broad cleanups", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-rust-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const docs = "apps/docs/.output";
  const dirs = [".turbo", docs, "coverage", "target"];
  for (const dir of dirs) mkdirSync(path.join(root, dir), { recursive: true });
  const targets = (...args: string[]) =>
    planCleanTargets(root, parseCleanArgs(args))
      .remove.map((item) => item.path)
      .sort();
  assert.deepEqual(targets("--dist"), [docs]);
  assert.deepEqual(targets("--cache"), ["coverage"]);
  assert.deepEqual(targets("--turbo"), [".turbo"]);
  assert.deepEqual(targets("--rust", "--dist"), [docs, "target"]);
  assert.deepEqual(targets("--all"), dirs);
  for (const args of [[], ["--all"], ["--deep"]]) {
    assert.deepEqual(targets(...args, "--no-rust"), [".turbo", docs, "coverage"]);
  }
  await runClean({ root, ...parseCleanArgs(["--rust"]) });
  assert(!existsSync(path.join(root, "target")));
  assert.deepEqual(targets(), [".turbo", docs, "coverage"]);
});

test("invalid flags and stray arguments never fall back to a default cleanup", () => {
  for (const args of [
    ["--dr-run"],
    ["--dry-run=false"],
    ["target"],
    ["--rust", "--no-rust"],
    ["--no-dry-run"],
  ]) {
    assert.throws(() => parseCleanArgs(args));
  }
});

test("clean never follows linked build paths or removes a reserved target", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-linked-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const external = path.join(root, "shared");
  mkdirSync(path.join(root, "apps"), { recursive: true });
  mkdirSync(path.join(external, ".output"), { recursive: true });
  symlinkSync(external, path.join(root, "apps/docs"), "junction");
  mkdirSync(path.join(root, "target/.publishing"), { recursive: true });
  const plan = await runClean({ root });
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(
    plan.skipped.map((item) => item.path),
    ["apps/docs/.output", "target"],
  );
  assert(existsSync(path.join(external, ".output")));
  assert(existsSync(path.join(root, "target/.publishing")));
});

test.for([false, true])(
  "clean respects runtime publication in the cache root (deep=%s)",
  async (deep, t) => {
    const root = mkdtempSync(path.join(tmpdir(), "kipivo-publish-"));
    t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const runtimes = ["apps/desktop/.cache/runtime", "crates/cli/.cache/test"];
    const caches = runtimes.map((name) => path.posix.dirname(name));
    for (const name of runtimes) mkdirSync(path.join(root, name), { recursive: true });
    for (const cache of caches) mkdirSync(path.join(root, cache, ".publishing"));
    const plan = await runClean({ root, cache: true, deep });
    assert.deepEqual(plan.remove, []);
    assert.deepEqual(
      plan.skipped.map((item) => item.path),
      deep ? caches : runtimes,
    );
    for (const name of runtimes) assert(existsSync(path.join(root, name)));
    for (const cache of caches) assert(existsSync(path.join(root, cache, ".publishing")));
  },
);

test("clean removes targeted caches and preserves active .publishing reservations", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-clean-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(path.join(root, "apps/desktop/dist/.publishing"), { recursive: true });
  mkdirSync(path.join(root, "apps/desktop/.cache/runtime"), { recursive: true });
  mkdirSync(path.join(root, "apps/desktop/.cache/downloads"), { recursive: true });
  mkdirSync(path.join(root, ".turbo"), { recursive: true });
  mkdirSync(path.join(root, "target"), { recursive: true });
  mkdirSync(path.join(root, ".cache/playwright"), { recursive: true });
  writeFileSync(path.join(root, "apps/desktop/.cache/runtime/kipivo-core"), "x");

  const dry = planCleanTargets(root, { all: true });
  assert.deepEqual(dry.remove.map((item) => item.path).sort(), [
    ".turbo",
    "apps/desktop/.cache/runtime",
    "target",
  ]);
  assert.equal(dry.skipped.length, 1);
  assert.equal(dry.skipped[0]?.path, "apps/desktop/dist");

  const deepDry = planCleanTargets(root, { deep: true });
  assert.deepEqual(deepDry.remove.map((item) => item.path).sort(), [
    ".cache",
    ".turbo",
    "apps/desktop/.cache",
    "target",
  ]);

  await runClean({ root, all: true, rust: false, dryRun: false });
  assert.equal(existsSync(path.join(root, ".turbo")), false);
  assert.equal(existsSync(path.join(root, "apps/desktop/.cache/runtime")), false);
  assert.equal(existsSync(path.join(root, "apps/desktop/.cache/downloads")), true);
  assert.equal(existsSync(path.join(root, "target")), true);
  assert.equal(existsSync(path.join(root, "apps/desktop/dist/.publishing")), true);

  await runClean({ root, deep: true, dryRun: false });
  assert.equal(existsSync(path.join(root, "apps/desktop/.cache")), false);
  assert.equal(existsSync(path.join(root, "target")), false);
  assert.equal(existsSync(path.join(root, ".cache")), false);
  assert.equal(existsSync(path.join(root, "apps/desktop/dist/.publishing")), true);
});
