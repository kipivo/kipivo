import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { cargoExecutable, parseRustCheckArgs, runCargo, runRustCheck } from "./rust.js";

test("Cargo prefers the configured toolchain and falls back to PATH without changing the caller", async () => {
  const root = await mkdtemp(join(tmpdir(), "kipivo-cargo-"));
  try {
    const home = join(root, "tool chain");
    const installed = join(home, "bin", "cargo");
    await mkdir(join(home, "bin"), { recursive: true });
    await writeFile(installed, '#!/bin/sh\necho "installed $1 $CARGO_TARGET_DIR"\n', {
      mode: 0o755,
    });
    await writeFile(join(root, "cargo"), '#!/bin/sh\necho "fallback $1"\n', { mode: 0o755 });
    const env = Object.freeze({ CARGO_HOME: home, PATH: root, CARGO_TARGET_DIR: "custom output" });
    assert.equal(
      runCargo(["build"], { env, capture: true }).trim(),
      "installed build custom output",
    );
    await rm(installed);
    assert.equal(runCargo(["metadata"], { env, capture: true }).trim(), "fallback metadata");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("parseRustCheckArgs preserves passthrough flags for both explicit and default tasks", () => {
  assert.deepEqual(parseRustCheckArgs({ task: "all" }, []), { task: "all", extra: [] });
  assert.deepEqual(parseRustCheckArgs({ task: "fmt" }, ["fmt"]), { task: "fmt", extra: [] });
  assert.deepEqual(parseRustCheckArgs({ task: "test" }, ["test", "--", "--nocapture"]), {
    task: "test",
    extra: ["--", "--nocapture"],
  });
  assert.deepEqual(parseRustCheckArgs({ task: "all" }, ["--", "--nocapture"]), {
    task: "all",
    extra: ["--", "--nocapture"],
  });
});

test("rejects unsupported Rust checks before starting Cargo", () => {
  assert.throws(() => runRustCheck("update"), /Unknown Rust check: update/);
});

const binary = {
  reason: "compiler-artifact",
  target: { kind: ["bin"], name: "kipivo-core" },
  profile: { test: false },
  executable: "/tmp/alternate target/release/kipivo-core",
  fresh: true,
};

test("Cargo selection accepts a cached executable and ignores other targets", () => {
  const events = [
    { ...binary, target: { kind: ["bin"], name: "other" } },
    { ...binary, target: { kind: ["custom-build"], name: "kipivo-core" } },
    { ...binary, profile: { test: true } },
    binary,
    { reason: "build-finished", success: true },
  ];
  assert.equal(
    cargoExecutable(events.map((e) => JSON.stringify(e)).join("\n"), "kipivo-core"),
    binary.executable,
  );
});

test("Cargo selection fails on absent, ambiguous or relative executable paths", () => {
  for (const events of [
    [],
    [binary, binary],
    [{ ...binary, executable: null }],
    [{ ...binary, executable: "stale/kipivo-core" }],
  ]) {
    assert.throws(
      () => cargoExecutable(events.map((e) => JSON.stringify(e)).join("\n"), "kipivo-core"),
      /exactly one absolute/,
    );
  }
});

test("an alternate CLI output is selected even when both binaries have artifacts", () => {
  const cli = {
    ...binary,
    target: { kind: ["bin"], name: "kipivo-cli" },
    executable: join(tmpdir(), "custom target", "kipivo-cli"),
  };
  assert.equal(
    cargoExecutable(JSON.stringify(binary) + "\n" + JSON.stringify(cli), "kipivo-cli"),
    cli.executable,
  );
});
