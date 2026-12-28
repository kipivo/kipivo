import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "vitest";
import contract from "../../tests/fixtures/sensitive-paths.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "../..");

function read(relative: string) {
  return readFileSync(path.join(root, relative), "utf8");
}

test("Rust and Go enforce the same sensitive-path contract", () => {
  const rustPaths = read("crates/security/src/paths.rs");
  const rustSandbox = read("crates/security/src/sandbox.rs");
  const goPaths = read("internal/host/changes.go");
  const goFiles = read("internal/host/project_files.go");
  const goAnalysis = read("internal/host/analysis.go");
  // The host checks every component of every result, including documents
  // visible in the file panel. TestGitPathContract exercises this on disk.
  assert.ok(goAnalysis.includes("!visibleFileName(h.Path)"));
  assert.ok(goFiles.includes("return reviewable(name) &&"));
  assert.ok(goPaths.includes('strings.HasPrefix(part, ".")'));
  const goBlocked = (name: string) => name.startsWith(".") || goPaths.includes(`"${name}"`);

  for (const name of contract.blockedNames) {
    assert.ok(
      rustPaths.includes(`"${name}"`),
      `crates/security/src/paths.rs is missing blocked name "${name}"`,
    );
    assert.ok(goBlocked(name), `internal/host/changes.go is missing blocked name "${name}"`);
  }

  for (const envFile of contract.blockedEnvExamples) {
    assert.ok(goBlocked(envFile), `Go must block ${envFile}`);
  }
  assert.ok(rustPaths.includes('starts_with(".env.")'));
  assert.ok(rustSandbox.includes("\\\\.env($|\\\\.)"));

  for (const ext of contract.blockedExtensions) {
    assert.ok(rustPaths.includes(`"${ext}"`), `Rust paths.rs missing extension "${ext}"`);
    assert.ok(goPaths.includes(`".${ext}"`), `Go changes.go missing extension ".${ext}"`);
  }

  for (const dir of contract.sandboxDeniedDirs) {
    const bare = dir.replace(/^\./, "");
    assert.ok(
      rustSandbox.includes(bare),
      `crates/security/src/sandbox.rs Seatbelt deny regex missing "${dir}"`,
    );
  }
});
