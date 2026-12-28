import assert from "node:assert/strict";
import { renderUsage, runCommand } from "citty";
import { test } from "vitest";
import { defineDesktopCommand, desktopCommand, desktopRoot, withDesktopCwd } from "./cli.js";

test("desktop CLI registers every expected subcommand lazily", async () => {
  const names = Object.keys(desktopCommand.subCommands).sort();
  assert.deepEqual(names, [
    "bench-host",
    "bundle",
    "check-host",
    "dev",
    "dev-host",
    "e2e",
    "generate",
    "integrations",
    "runtime",
    "smoke",
    "verify-bundle",
  ]);
  for (const [name, loader] of Object.entries(desktopCommand.subCommands)) {
    assert.equal(typeof loader, "function", `${name} must be lazy-loaded`);
    const resolved = await loader();
    assert.equal(resolved.meta.name, name);
    assert.equal(typeof resolved.run, "function");
  }
});

test("desktop CLI renders usage with all subcommands", async () => {
  const usage = await renderUsage(desktopCommand);
  assert.match(usage, /desktop/);
  for (const name of Object.keys(desktopCommand.subCommands)) {
    assert(usage.includes(name), `usage output missing ${name}`);
  }
});

test("withDesktopCwd and defineDesktopCommand run inside apps/desktop and restore cwd", async () => {
  const before = process.cwd();
  let observed = "";
  await withDesktopCwd(() => {
    observed = process.cwd();
  });
  assert.equal(observed, desktopRoot);
  assert.equal(process.cwd(), before);

  let wrappedCwd = "";
  const cmd = defineDesktopCommand({
    meta: { name: "sample" },
    run() {
      wrappedCwd = process.cwd();
    },
  });
  await runCommand(cmd, { rawArgs: [] });
  assert.equal(wrappedCwd, desktopRoot);
  assert.equal(process.cwd(), before);
});

test("a failed desktop task restores the caller's working directory", async () => {
  const before = process.cwd();
  await assert.rejects(
    withDesktopCwd(async () => {
      assert.equal(process.cwd(), desktopRoot);
      throw new Error("failed task");
    }),
    /failed task/,
  );
  assert.equal(process.cwd(), before);
});
