import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { checkDocCommands, checkDocLinks } from "./doc-links.js";

const repoRoot = path.resolve(import.meta.dirname, "../..");

test("repository guides, public docs and skills reference existing pages and Bun scripts", () => {
  assert.deepEqual(checkDocLinks(repoRoot), []);
  assert.deepEqual(checkDocCommands(repoRoot), []);
});

test("detects missing relative files and missing markdown heading anchors while ignoring code fences", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-docs-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "docs"), { recursive: true });
  writeFileSync(
    path.join(root, "README.md"),
    [
      "# Title",
      "",
      "Valid [guide](docs/guide.md#setup-steps) and self [top](#title).",
      "Missing file [gone](docs/missing.md).",
      "Missing anchor [bad](docs/guide.md#wrong-section).",
      "```md",
      "[ignored-in-code](docs/does-not-exist.md#nope)",
      "```",
    ].join("\n"),
  );
  writeFileSync(path.join(root, "docs/guide.md"), "# Guide\n\n## Setup steps\n");

  const errors = checkDocLinks(root);
  assert.equal(errors.length, 2);
  assert(errors.some((e) => e.includes('broken relative link "docs/missing.md"')));
  assert(errors.some((e) => e.includes('missing heading anchor "#wrong-section"')));
});

test("checks public MDX routes, section links and sidebar entries", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-site-links-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const site = path.join(root, "apps/docs/content/docs");
  mkdirSync(site, { recursive: true });
  writeFileSync(path.join(site, "meta.json"), JSON.stringify({ pages: ["index", "cli", "gone"] }));
  writeFileSync(
    path.join(site, "index.mdx"),
    [
      "[CLI](/docs/cli#model-connections)",
      "[No page](/docs/missing)",
      "[No heading](/docs/cli#missing)",
      "[Malformed](/docs/cli#%zz)",
      "```md",
      "[Example](/docs/ignored)",
      "```",
    ].join("\n"),
  );
  writeFileSync(path.join(site, "cli.mdx"), "## Model connections\n\n[Home](/docs)\n");

  const errors = checkDocLinks(root);
  assert.equal(errors.length, 4);
  for (const expected of ["gone", "/docs/missing", "/docs/cli#missing", "/docs/cli#%zz"])
    assert.ok(
      errors.some((e) => e.includes(expected)),
      expected,
    );
});

test("checks documented Bun scripts against the root and filtered workspace manifests", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-doc-commands-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "apps/demo"), { recursive: true });
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      workspaces: { packages: ["apps/*"] },
      scripts: { "dev:web": "example" },
    }),
  );
  writeFileSync(
    path.join(root, "apps/demo/package.json"),
    JSON.stringify({
      name: "demo",
      scripts: { test: "example" },
    }),
  );
  writeFileSync(
    path.join(root, "README.md"),
    [
      "Start with `bun run dev:web` and `bun run --filter demo test`.",
      "This no longer exists: `bun run dev`.",
      "```sh",
      "bun run --filter @demo/gone test",
      "bun run --filter demo missing",
      "```",
      "```text",
      "bun run example",
      "```",
    ].join("\n"),
  );
  const errors = checkDocCommands(root);
  assert.equal(errors.length, 3);
  for (const expected of ["bun run dev", "@demo/gone", "demo missing"])
    assert.ok(
      errors.some((e) => e.includes(expected)),
      expected,
    );
});

test("a decision must be reachable from the ADR index", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-adr-index-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const adr = path.join(root, "docs/adr");
  mkdirSync(adr, { recursive: true });
  writeFileSync(path.join(adr, "0001-indexed.md"), "# First decision");
  writeFileSync(path.join(adr, "0002-omitted.md"), "# Second decision");
  writeFileSync(
    path.join(adr, "README.md"),
    [
      "[One](./0001-indexed.md#first-decision)",
      "```md",
      "[Example](./0002-omitted.md)",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(checkDocLinks(root), ['docs/adr/README.md: missing decision "0002-omitted.md"']);
});
