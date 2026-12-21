import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { generate } from "./generate.mjs";

test("declarations keep ICU literals and follow catalog renames", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kipivo-i18n-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "account.json");
  const text = 'Hello, "{name}"\n';
  writeFileSync(source, JSON.stringify({ greeting: { title: text } }));
  generate(dir);

  const old = join(dir, "account.d.json.ts");
  assert.ok(readFileSync(old, "utf8").includes(JSON.stringify(text)));
  const renamed = join(dir, "common.json");
  renameSync(source, renamed);
  generate(dir);
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(join(dir, "common.d.json.ts")));

  writeFileSync(renamed, JSON.stringify({ greeting: { title: 42 } }));
  assert.throws(() => generate(dir), /common\.json\.greeting\.title/);
});
