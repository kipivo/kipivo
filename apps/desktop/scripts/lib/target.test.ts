import assert from "node:assert/strict";
import { test } from "vitest";
import { resolveDesktopTarget, UnsupportedTargetError } from "./target.js";

test("resolveDesktopTarget maps macOS arm64 and x64 consistently", () => {
  const arm64 = resolveDesktopTarget("darwin", "arm64");
  assert.deepEqual(arm64, {
    platform: "darwin",
    arch: "arm64",
    machArch: "arm64",
    go: {
      CGO_ENABLED: "0",
      GOOS: "darwin",
      GOARCH: "arm64",
      GOARM64: "v8.0",
    },
    rustTriple: "aarch64-apple-darwin",
    zipTag: "macOS-arm64",
  });
  assert.equal(Object.isFrozen(arm64), true);
  assert.equal(Object.isFrozen(arm64.go), true);

  const x64 = resolveDesktopTarget("darwin", "x64");
  assert.deepEqual(x64, {
    platform: "darwin",
    arch: "x64",
    machArch: "x86_64",
    go: {
      CGO_ENABLED: "0",
      GOOS: "darwin",
      GOARCH: "amd64",
      GOAMD64: "v1",
    },
    rustTriple: "x86_64-apple-darwin",
    zipTag: "macOS-x64",
  });
  assert.equal(Object.isFrozen(x64), true);
  assert.equal(Object.isFrozen(x64.go), true);
});

test("Linux is CLI only on every architecture", () => {
  for (const arch of ["x64", "arm64", "arm"]) {
    assert.throws(
      () => resolveDesktopTarget("linux", arch),
      (error) => error instanceof UnsupportedTargetError && /Kipivo CLI only/.test(error.message),
    );
  }
});

test("resolveDesktopTarget rejects unsupported platforms and architectures", () => {
  for (const [platform, arch] of [
    ["darwin", "ia32"],
    ["win32", "arm64"],
    ["win32", "ia32"],
  ] as const) {
    assert.throws(() => resolveDesktopTarget(platform, arch), UnsupportedTargetError);
  }
});
