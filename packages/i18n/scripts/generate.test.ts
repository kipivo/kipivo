import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { generate } from "./generate.js";

test("declarations preserve literal types for the two web inputs only", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kipivo-i18n-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const text = 'Hello, "{name}"\n';
  writeFileSync(join(dir, "web.json"), JSON.stringify({ greeting: { title: text } }));
  writeFileSync(join(dir, "common.json"), JSON.stringify({ cancel: "Cancel" }));
  writeFileSync(join(dir, "native.json"), JSON.stringify({ days: ["Sun", "Mon"] }));
  writeFileSync(join(dir, "desktop.json"), JSON.stringify({ label: "Desktop" }));

  generate(dir);
  assert.deepEqual(
    readdirSync(dir)
      .filter((name) => name.endsWith(".ts"))
      .sort(),
    ["common.d.json.ts", "web.d.json.ts"],
  );
  assert.ok(readFileSync(join(dir, "web.d.json.ts"), "utf8").includes(JSON.stringify(text)));
  assert.ok(readFileSync(join(dir, "common.d.json.ts"), "utf8").includes('"Cancel"'));

  writeFileSync(join(dir, "web.json"), JSON.stringify({ greeting: { title: 42 } }));
  assert.throws(() => generate(dir), /web\.json\.greeting\.title/);
});
