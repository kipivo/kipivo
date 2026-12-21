import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { buildTarget, verifyBundledNode } from "./node-runtime.mjs";

test("desktop flags select the target, ignoring arguments after the separator", () => {
  const target = "aarch64-apple-darwin";
  for (const flags of [
    ["--target", target],
    ["-t", target],
    ["--target=" + target],
    ["-t" + target],
  ]) {
    assert.equal(buildTarget(["dev", "--ci", ...flags], "other"), target);
  }
  assert.equal(buildTarget(["--", "--target", "other"], target), target);
  assert.throws(() => buildTarget(["--target"]), /Missing/);
});

test("installer verification executes a standalone settings request and rejects bad output", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "kipivo-check-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, "fixture.mjs");
  await writeFile(
    script,
    `
    import { readFileSync, realpathSync, existsSync } from "node:fs";
    import { dirname } from "node:path";
    const [, , mode, profile] = process.argv;
    if (process.env.PATH || mode !== "settings" || realpathSync(dirname(profile)) !== realpathSync(process.cwd()) || existsSync(profile))
      process.exit(1);
    if (JSON.parse(readFileSync(0,"utf8")).type === "list") console.log("[]");
  `,
  );
  await verifyBundledNode(process.execPath, script);
  await writeFile(script, 'console.log("unavailable")');
  await assert.rejects(verifyBundledNode(process.execPath, script), /Unexpected/);
});
