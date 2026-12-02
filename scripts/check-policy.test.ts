import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkPolicy } from "./check-policy";

let root: string;

function write(file: string, source = "") {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kipivo-policy-"));
  write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      workspaces: { packages: ["packages/*", "apps/*", "docs"] },
      packageManager: "bun@1.4.4",
    }),
  );
  write("rust-toolchain.toml", '[toolchain]\nchannel = "1.95.0" # pinned\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("finds stale workspaces and missing export files in conditional, fallback and wildcard exports", () => {
  mkdirSync(join(root, "packages/tokens"), { recursive: true });
  write("apps/broken/package.json", "{");
  write("docs/package.json", "{}");
  write(
    "packages/ui/package.json",
    JSON.stringify({
      name: "@fixture/ui",
      exports: {
        ".": { types: "./src/index.d.ts", import: ["./src/index.ts", "./src/legacy.ts", null] },
        "./component/*": "./src/components/*.tsx",
        "./build/*": "./*/output.js",
        "./missing/*": "./missing/*.tsx",
        "./directory": "./src/components",
        "./not-a-directory": "./src/index.ts/child.ts",
      },
    }),
  );
  write("packages/ui/src/index.ts");
  write("packages/ui/src/components/nested/button.tsx");
  write("packages/ui/dist/output.js");
  write("packages/file.txt");

  expect(checkPolicy(root)).toEqual([
    "apps/broken/package.json: expected a valid package.json with a name",
    "docs/package.json: expected a valid package.json with a name",
    "packages/tokens/package.json: missing package.json",
    "packages/ui/package.json: missing export target ./missing/*.tsx",
    "packages/ui/package.json: missing export target ./src/components",
    "packages/ui/package.json: missing export target ./src/index.d.ts",
    "packages/ui/package.json: missing export target ./src/index.ts/child.ts",
    "packages/ui/package.json: missing export target ./src/legacy.ts",
  ]);
});

test("resolves Markdown links, references and GitHub heading slugs", () => {
  write("docs/package.json", JSON.stringify({ name: "docs" }));
  write(
    "README.md",
    [
      "# Hello, **World** & `Run.start`",
      "# Hello, **World** & `Run.start`",
      "",
      "[duplicate](#hello-world--runstart-1)",
      "[Chinese][topic]",
      "[a file](<docs/A (guide).md#another-heading>)",
      "[external](https://example.com/missing.md#section)",
      "",
      "[topic]: architecture/guide.md#%E6%A6%82%E8%A7%88%E4%B8%AD%E6%96%87",
      "",
      "```md",
      "[example](missing.md)",
      "```",
    ].join("\n"),
  );
  write("architecture/guide.md", "# 概览：中文\n\n[Home](../README.md#hello-world--runstart)\n");
  write("docs/A (guide).md", "Another Heading\n---------------\n");

  expect(checkPolicy(root)).toEqual([]);
});

test("reports missing Markdown paths and fragment targets", () => {
  write(
    "AGENTS.md",
    [
      "# 工程约束",
      "[Moved section](architecture/guide.md#old-section)",
      "[Missing](architecture/absent.md#section)",
      "[Missing local](#旧标题)",
      "[Malformed](guide%ZZ.md)",
    ].join("\n"),
  );
  write("architecture/guide.md", "# Current section\n\n[More](../missing.md)\n");
  write("other.md", "[Outside the scope](missing.md)");

  expect(checkPolicy(root)).toEqual([
    "AGENTS.md: broken relative link architecture/absent.md#section",
    "AGENTS.md: malformed URL encoding in guide%ZZ.md",
    "AGENTS.md: missing Markdown heading for #旧标题",
    "AGENTS.md: missing Markdown heading for architecture/guide.md#old-section",
    "architecture/guide.md: broken relative link ../missing.md",
  ]);
});

test("compares explicit workflow and deployment pins with the root toolchains", () => {
  write(
    ".github/workflows/nested/build.yml",
    [
      "jobs:",
      "  build:",
      "    container: { image: 'oven/bun:1.4.4-alpine' }",
      "    steps:",
      "      - uses: oven-sh/setup-bun@v2",
      "        with:",
      "          bun-version: '1.4.3' # old",
      "      - uses: dtolnay/rust-toolchain@1.94.0",
      "      - uses: actions-rust-lang/setup-rust-toolchain@v1",
      "        with: { toolchain: '1.95.0' }",
      "      - run: rustup toolchain install 1.95.0",
      "  lint:",
      "    container: rust:1.93.0-slim",
    ].join("\n"),
  );
  write(
    "Dockerfile.dev",
    [
      "FROM --platform=$BUILDPLATFORM oven/bun:1.4.2-alpine AS build",
      "FROM oven/bun:alpine AS dev",
      "FROM oven/bun:latest AS latest",
      "FROM rust:slim AS unpinned",
      "FROM rust AS implicit",
      "FROM rust:1.95.0-trixie AS runner",
      "# FROM rust:1.94.0",
      "ARG BUN_VERSION=1.4.3",
    ].join("\n"),
  );
  write("infra/deploy/build.sh", "BUN_VERSION=1.4.4 # RUST_VERSION=1.80.0\nrustup default 1.93.0");
  write("infra/deploy/compose.yml", "services:\n  build:\n    image: rust:1.94.0-slim\n");

  expect(checkPolicy(root)).toEqual([
    ".github/workflows/nested/build.yml: Rust action toolchain pins Rust 1.94.0, expected 1.95.0",
    ".github/workflows/nested/build.yml: bun-version pins Bun 1.4.3, expected 1.4.4",
    ".github/workflows/nested/build.yml: rust:1.93.0-slim pins Rust 1.93.0, expected 1.95.0",
    "Dockerfile.dev: BUN_VERSION pins Bun 1.4.3, expected 1.4.4",
    "Dockerfile.dev: oven/bun:1.4.2-alpine pins Bun 1.4.2, expected 1.4.4",
    "infra/deploy/build.sh: Rust toolchain pins Rust 1.93.0, expected 1.95.0",
    "infra/deploy/compose.yml: rust:1.94.0-slim pins Rust 1.94.0, expected 1.95.0",
  ]);
});

test("allows spec files only inside tests/e2e and skips installed and generated files", () => {
  const misplaced = ["cjs", "js", "jsx", "mjs", "ts", "tsx"].map(
    (extension) => "scripts/e2e/example.spec." + extension,
  );
  misplaced.unshift(".github/fixtures/example.spec.ts");
  for (const file of misplaced) write(file);
  write("scripts/example.test.ts");
  write("tests/e2e/nested/example.spec.ts");
  write("node_modules/dependency/example.spec.ts");
  write("dist/example.spec.js");

  expect(checkPolicy(root)).toEqual(
    misplaced.map((file) => file + ": *.spec.* belongs under tests/e2e/; use *.test.* here"),
  );
});
