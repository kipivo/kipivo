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
  const hook = join(scripts, "typescript.ts");
  copyFileSync(new URL("./typescript.ts", import.meta.url), hook);
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(join(src, "value.ts"), "export const value: number = 42;");
  writeFileSync(join(src, "existing.js"), "export default true;");
  writeFileSync(join(src, "existing.ts"), "throw new Error();");
  writeFileSync(join(dependency, "package.json"), '{"type":"module","exports":"./index.js"}');
  writeFileSync(join(dependency, "index.js"), 'import "./missing.js";');
  writeFileSync(join(dependency, "missing.ts"), "export {};");
  const entry = join(root, "scripts/entry.ts");
  writeFileSync(join(scripts, "value.ts"), "export const answer: number = 42;");
  writeFileSync(
    join(src, "main.ts"),
    `import assert from "node:assert/strict";
     import { value } from "./value.js";
     assert.equal(value, 42);
     assert.equal((await import("./existing.js")).default, true);
     await assert.rejects(import("example"), { code: "ERR_MODULE_NOT_FOUND" });`,
  );
  writeFileSync(
    entry,
    `import assert from "node:assert/strict";
     import { answer } from "./workspace/value.js";
     assert.equal(answer, 42);
     await import("../apps/example/src/main.js");`,
  );
  execFileSync(process.execPath, ["--import", "./scripts/workspace/typescript.ts", entry], {
    cwd: root,
  });
});
