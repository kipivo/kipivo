import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { maintainWindowsCache } from "./windows-cache.mjs";

function fixture(t) {
  const workspace = mkdtempSync(join(tmpdir(), "kipivo-cache-"));
  t.onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  const cache = (name) => join(workspace, "desktop-cache-v1", name);
  function add(name) {
    mkdirSync(cache(name), { recursive: true });
    writeFileSync(join(cache(name), "data"), "sample");
  }
  const log = vi.fn();
  const run = (free, options) =>
    maintainWindowsCache({
      workspace,
      environment: "dev",
      log,
      freeGiB: () => free,
      ...options,
    });
  return { cache, add, log, run };
}

test("healthy volumes skip all cache scans", (t) => {
  const { run, add } = fixture(t);
  add("target/debug");
  const oversized = vi.fn(() => true);
  run(12, { oversized });
  assert.equal(oversized.mock.calls.length, 0);
});

for (const environment of ["dev", "prod"]) {
  test(`low space evicts the other release first and preserves ${environment}`, (t) => {
    const { run, add, cache } = fixture(t);
    const dev = "target/dev/release";
    const prod = "target/release";
    const [active, inactive] = environment === "dev" ? [dev, prod] : [prod, dev];
    for (const name of [active, inactive, "turbo", "target/debug", "sccache"]) add(name);
    const freeGiB = () => (existsSync(cache(inactive)) ? 9 : 12);
    const oversized = vi.fn(() => true);
    run(9, { environment, freeGiB, oversized });
    assert.ok(!existsSync(cache(inactive)));
    assert.equal(oversized.mock.calls.length, 0);
    for (const name of [active, "turbo", "target/debug", "sccache"])
      assert.ok(existsSync(cache(name)));
  });
}

test("moderate pressure removes only oversized caches and skips dependency stores", (t) => {
  const { run, add, cache, log } = fixture(t);
  for (const name of ["turbo", "target/debug", "target/dev/release", "pnpm", "cargo/registry"])
    add(name);
  const oversized = vi.fn((path, limit) => path === cache("target/debug") && limit === 5);
  run(10, { oversized });
  assert.ok(!existsSync(cache("target/debug")));
  assert.deepEqual(oversized.mock.calls, [
    [cache("turbo"), 0.25],
    [cache("target/dev/release"), 3],
    [cache("target/debug"), 5],
  ]);
  assert.match(log.mock.lastCall[0], /::warning::/);
});

test("rechecks the reserve between dependency stores", (t) => {
  const { run, add, cache } = fixture(t);
  add("cargo/registry");
  add("pnpm");
  run(7, { freeGiB: () => (existsSync(cache("cargo/registry")) ? 7 : 10), oversized: () => true });
  assert.ok(!existsSync(cache("cargo/registry")));
  assert.ok(existsSync(cache("pnpm")));
});

test("critical space fails before building without wiping small active caches", (t) => {
  const { run, add, cache } = fixture(t);
  add("target/debug/build");
  add("pnpm");
  run(8);
  assert.throws(() => run(7.99), /Less than 8 GiB/);
  assert.ok(existsSync(cache("target/debug/build/data")));
  assert.ok(existsSync(cache("pnpm/data")));
});

test("never cleans a release through a linked target directory", (t) => {
  const { run, add, cache, log } = fixture(t);
  add("unrelated/release");
  symlinkSync(cache("unrelated"), cache("target"), "junction");
  run(9);
  assert.ok(existsSync(cache("unrelated/release/data")));
  assert.ok(log.mock.calls.some(([line]) => line.includes("Expected an unlinked cache directory")));
});
