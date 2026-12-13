import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("prerender links the built stylesheet including desktop feature utilities", () => {
  const html = readFileSync(".output/public/index.html", "utf8");
  const asset = html.match(/href="(\/assets\/app-[\w-]+\.css)"/)?.[1];
  assert.ok(asset, "No desktop stylesheet in the prerendered document");
  const css = readFileSync(".output/public" + asset, "utf8");
  // The chat footer uses this arbitrary utility, outside routes and the shared UI library.
  assert.match(css, /max-height:\s*66%/);
});
