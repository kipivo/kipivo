import assert from "node:assert/strict";
import { test } from "vitest";
import { rustVersion } from "../workspace/artifacts.js";
import { terminalTarget } from "./build.js";

test("terminal archives are versioned from the Rust workspace for each supported target", () => {
  for (const [platform, arch, triple, suffix] of [
    ["linux", "arm64", "aarch64-unknown-linux-gnu", "linux-arm64.tar.gz"],
    ["linux", "x64", "x86_64-unknown-linux-gnu", "linux-x64.tar.gz"],
    ["darwin", "arm64", "aarch64-apple-darwin", "darwin-arm64.tar.gz"],
    ["darwin", "x64", "x86_64-apple-darwin", "darwin-x64.tar.gz"],
    ["win32", "x64", "x86_64-pc-windows-msvc", "windows-x64.zip"],
  ] as const) {
    const target = terminalTarget(platform, arch);
    assert.equal(target.ext, platform === "win32" ? ".exe" : "");
    assert.equal(target.triple, triple);
    assert.equal(target.archive, "kipivo-" + rustVersion + "-" + suffix);
  }
  assert.throws(() => terminalTarget("linux", "s390x"), /glibc/);
  assert.throws(() => terminalTarget("win32", "arm64"), /Windows x64/);
});
