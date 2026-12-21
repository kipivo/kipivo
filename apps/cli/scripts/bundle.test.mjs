import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { linuxTarget, stage } from "./bundle.mjs";

test("CLI bundles request the matching Linux Node.js distribution", () => {
  assert.equal(linuxTarget("arm64"), "aarch64-unknown-linux-gnu");
  assert.equal(linuxTarget("x64"), "x86_64-unknown-linux-gnu");
  assert.throws(() => linuxTarget("../other"), /arm64 or x64/);
});

test.skipIf(process.platform === "win32")(
  "the launcher finds its own runtime and preserves arguments and the working directory",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "kipivo-bundle-"));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));
    const binary = join(dir, "fixture");
    const license = join(dir, "LICENSE");
    await writeFile(binary, '#!/bin/sh\nset -e\ntest -e sample\nprintf "%s\\n" "$@"\n');
    await writeFile(license, "sample license");
    await writeFile(join(dir, "sample"), "");
    await writeFile(join(dir, "kipivo.mjs"), "script");
    await writeFile(join(dir, "THIRD_PARTY_NOTICES.md"), "notices");
    const app = join(dir, "test folder");
    await stage(app, { binary, license }, dir);
    assert.deepEqual((await readdir(app)).sort(), [
      "README.md",
      "THIRD_PARTY_NOTICES.md",
      "bin",
      "kipivo",
      "kipivo.mjs",
    ]);
    assert.equal(await readFile(join(app, "bin/LICENSE"), "utf8"), "sample license");
    const link = join(dir, "run");
    await symlink(join(app, "kipivo"), link);
    const output = execFileSync(link, ["chat", "--project", "a b"], {
      cwd: dir,
      env: { PATH: "/bin:/usr/bin" },
      encoding: "utf8",
    });
    assert.deepEqual(output.trimEnd().split("\n").slice(1), ["chat", "--project", "a b"]);
    assert.equal(await readFile(output.split("\n")[0], "utf8"), "script");
  },
);
