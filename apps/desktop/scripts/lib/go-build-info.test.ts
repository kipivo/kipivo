import assert from "node:assert/strict";
import { test } from "vitest";
import intelInfo from "./fixtures/go-darwin-amd64.json" with { type: "json" };
// These are independent snapshots of the release fields from go version -m -json.
import armInfo from "./fixtures/go-darwin-arm64.json" with { type: "json" };
import { assertGoBuildInfo, parseGoModVersion, verifyGoBuildInfo } from "./go-build-info.js";
import { resolveDesktopTarget } from "./target.js";

const arm64 = resolveDesktopTarget("darwin", "arm64");
const x64 = resolveDesktopTarget("darwin", "x64");

test("parseGoModVersion reads the Go version directive from go.mod", () => {
  assert.equal(parseGoModVersion("module kipivo\n\ngo 1.27.3\n"), "1.27.3");
  assert.throws(() => parseGoModVersion("module kipivo\n"), /go\.mod/);
});

test("verifyGoBuildInfo accepts valid arm64 and x64 release fixtures", () => {
  for (const [target, buildInfo] of [
    [arm64, armInfo],
    [x64, intelInfo],
  ] as const) {
    const result = verifyGoBuildInfo({
      buildInfo,
      goModVersion: "1.27.3",
      target,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.mismatches, []);
    assertGoBuildInfo({ buildInfo, goModVersion: "1.27.3", target });
  }
});

test("the host must have the correct main module and desktop entry point", () => {
  for (const [change, field] of [
    [{ Path: "kipivo/apps/desktop/cmd/bridgeprobe" }, "Path"],
    [{ Main: { Path: "other" } }, "Main.Path"],
    [{ Main: undefined }, "Main.Path"],
  ] as const) {
    const { mismatches } = verifyGoBuildInfo({
      buildInfo: { ...armInfo, ...change },
      goModVersion: "1.27.3",
      target: arm64,
    });
    assert.deepEqual(
      mismatches.map((item) => item.field),
      [field],
    );
  }
});

test("reject unexpected and duplicate flags even when all required settings match", () => {
  for (const Key of [
    "-gcflags",
    "-asmflags",
    "-ldflags",
    "GOEXPERIMENT",
    "GOARCH",
    "-future-option",
  ] as const) {
    const buildInfo = { ...armInfo, Settings: [...armInfo.Settings, { Key, Value: "extra" }] };
    const { mismatches } = verifyGoBuildInfo({ buildInfo, goModVersion: "1.27.3", target: arm64 });
    assert.deepEqual(
      mismatches.map((item) => item.field),
      [Key],
    );
  }
});

test("verifyGoBuildInfo reports every contract violation in a structured list", () => {
  const polluted = {
    GoVersion: "go1.26.0",
    Settings: [
      { Key: "-buildmode", Value: "exe" },
      { Key: "-compiler", Value: "gc" },
      { Key: "-race", Value: "true" },
      { Key: "-tags", Value: "e2e" },
      { Key: "CGO_ENABLED", Value: "1" },
      { Key: "GOOS", Value: "darwin" },
      { Key: "GOARCH", Value: "amd64" },
      { Key: "GOARM64", Value: "v8.2" },
      { Key: "GOAMD64", Value: "v3" },
      { Key: "vcs", Value: "git" },
      { Key: "vcs.revision", Value: "deadbeef" },
    ],
  };

  const result = verifyGoBuildInfo({
    buildInfo: polluted,
    goModVersion: "1.27.3",
    target: arm64,
  });

  assert.equal(result.ok, false);
  const fields = result.mismatches.map((item) => item.field);
  for (const expectedField of [
    "GoVersion",
    "-trimpath",
    "CGO_ENABLED",
    "GOARCH",
    "GOARM64",
    "GOAMD64",
    "-race",
    "-tags",
    "vcs",
    "vcs.revision",
  ] as const) {
    assert.equal(fields.includes(expectedField), true, `missing mismatch for ${expectedField}`);
  }

  assert.throws(
    () => assertGoBuildInfo({ buildInfo: polluted, goModVersion: "1.27.3", target: arm64 }),
    /GoVersion[\s\S]*-trimpath[\s\S]*vcs\.revision/,
  );
});
