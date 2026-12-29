import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { collectDiagnostics, formatDiagnostics } from "./doctor.js";

const repoRoot = path.resolve(import.meta.dirname, "../..");

test("doctor passes when required toolchains satisfy repository pins including multi-digit semver", () => {
  const report = collectDiagnostics({
    root: repoRoot,
    platform: "darwin",
    arch: "arm64",
    exists: () => true,
    exec: (cmd) => {
      if (cmd === "node") return "v24.24.0";
      if (cmd === "bun") return "1.5.0";
      if (cmd === "go") return "go version go1.100.0 darwin/arm64";
      if (cmd === "cargo") return "cargo 1.101.0";
      if (cmd === "rustc") return "rustc 1.101.0";
      if (cmd === "docker") return "Docker version 27.5.1";
      return null;
    },
  });
  assert.equal(report.ok, true);
  assert(report.checks.every((c) => c.status === "ok"));
  assert.match(formatDiagnostics(report, { color: false }), /\[OK  \] node/);
});

test("doctor warns when Go or Rust versions are older than repository pins", () => {
  const report = collectDiagnostics({
    root: repoRoot,
    platform: "darwin",
    arch: "arm64",
    exists: () => true,
    exec: (cmd) => {
      if (cmd === "node") return "v24.24.0";
      if (cmd === "bun") return "1.5.0";
      if (cmd === "go") return "go version go1.9.0 darwin/arm64";
      if (cmd === "cargo") return "cargo 1.100.0";
      if (cmd === "rustc") return "rustc 1.100.0";
      if (cmd === "docker") return "Docker version 27.5.1";
      return null;
    },
  });
  assert.equal(report.ok, true);
  const goCheck = report.checks.find((c) => c.name === "go");
  const rustCheck = report.checks.find((c) => c.name === "rust");
  assert.equal(goCheck?.status, "warn");
  assert.equal(rustCheck?.status, "warn");
});

test("doctor checks the Node executable even under a different scripting runtime", () => {
  const report = collectDiagnostics({
    root: repoRoot,
    exec: (cmd) => (cmd === "node" ? "v20.11.0" : null),
  });
  const node = report.checks.find((check) => check.name === "node");
  assert.equal(node?.status, "fail");
  assert.match(node.detail, /20\.11\.0/);
});

test("doctor reports missing toolchains", () => {
  const report = collectDiagnostics({
    root: repoRoot,
    platform: "linux",
    arch: "x64",
    exists: () => false,
    exec: () => null,
  });
  assert.equal(report.ok, false);
  const byName = Object.fromEntries(report.checks.map((c) => [c.name, c.status]));
  assert.equal(byName.node, "fail");
  assert.equal(report.checks.find((c) => c.name === "node")?.detail, "not found on PATH");
  assert.equal(byName.bun, "fail");
  assert.equal(byName.go, "fail");
  assert.equal(byName.rust, "fail");
  assert.equal(byName.docker, "warn");
  assert.equal(byName.playwright, "info");
});
