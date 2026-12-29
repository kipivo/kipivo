import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "vitest";

const checkout = resolve(import.meta.dirname, "../..");

test("Bun runs the TypeScript entry points without loading checkout dotenv files", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kipivo scripts "));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [".", "apps/desktop"]) {
    mkdirSync(join(root, dir), { recursive: true });
    copyFileSync(join(checkout, dir, "package.json"), join(root, dir, "package.json"));
    writeFileSync(join(root, dir, ".env"), "KIPIVO_TEST_DOTENV=unexpected\n");
  }

  // Run the real package commands against small inputs instead of installing
  // skills, compiling Rust or launching a desktop window.
  for (const [dir, command, entry, ...args] of [
    [".", "postinstall", "scripts/workspace/dependency-skills.ts"],
    [".", "cli", "scripts/cli.ts"],
    [".", "dev:cli", "scripts/terminal/run.ts", "dev"],
    [".", "build:cli", "scripts/terminal/run.ts", "build"],
    ["apps/desktop", "cli", "scripts/cli.ts"],
  ] as const) {
    const cwd = join(root, dir);
    const file = join(cwd, entry);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(join(dirname(file), "source.ts"), 'export const value: string = "loaded";');
    writeFileSync(
      file,
      `
      import { value } from "./source.js";
      import assert from "node:assert/strict";
      assert.ok(process.versions.bun);
      assert.equal(process.env.KIPIVO_TEST_DOTENV, undefined);
      assert.equal(value, "loaded");
      console.log(JSON.stringify(process.argv.slice(2)));
    `,
    );
    const output = execFileSync("bun", ["run", command, "fixture argument"], {
      cwd,
      env: { ...process.env, KIPIVO_TEST_DOTENV: undefined },
      encoding: "utf8",
      stdio: "pipe",
    });
    assert.deepEqual(JSON.parse(output), [...args, "fixture argument"]);
  }
});
