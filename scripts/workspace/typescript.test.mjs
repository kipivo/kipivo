import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

test("direct Node execution resolves workspace sources and preserves JavaScript and dependency paths", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kipivo source "));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts/workspace");
  const src = join(root, "apps/example/src");
  const dependency = join(root, "apps/example/node_modules/example");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(src, { recursive: true });
  mkdirSync(dependency, { recursive: true });
  const hook = join(scripts, "typescript.mjs");
  copyFileSync(new URL("./typescript.mjs", import.meta.url), hook);
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(join(src, "value.ts"), "export const value: number = 42;");
  writeFileSync(join(src, "existing.js"), "export default true;");
  writeFileSync(join(src, "existing.ts"), "throw new Error();");
  writeFileSync(join(dependency, "package.json"), '{"type":"module","exports":"./index.js"}');
  writeFileSync(join(dependency, "index.js"), 'import "./missing.js";');
  writeFileSync(join(dependency, "missing.ts"), "export {};");
  const entry = join(src, "main.ts");
  writeFileSync(
    entry,
    `import assert from "node:assert/strict";
     import { value } from "./value.js";
     assert.equal(value, 42);
     assert.equal((await import("./existing.js")).default, true);
     await assert.rejects(import("example"), { code: "ERR_MODULE_NOT_FOUND" });`,
  );
  execFileSync(process.execPath, ["--import", "./scripts/workspace/typescript.mjs", entry], {
    cwd: root,
  });
});
