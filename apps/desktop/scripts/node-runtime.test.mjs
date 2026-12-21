import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { buildTarget, distribution, verifiedArchive, verifyBundledNode } from "./node-runtime.mjs";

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

test("installer runtimes follow the workspace version and target architecture", async () => {
  const tools = await readFile(new URL("../../../mise.toml", import.meta.url), "utf8");
  const version = tools.match(/^node = "([^"]+)"/m)[1];
  const targets = [
    ["aarch64-apple-darwin", "darwin-arm64.tar.gz"],
    ["x86_64-apple-darwin", "darwin-x64.tar.gz"],
    ["aarch64-unknown-linux-gnu", "linux-arm64.tar.gz"],
    ["x86_64-unknown-linux-gnu", "linux-x64.tar.gz"],
    ["x86_64-unknown-linux-musl", "linux-x64-musl.tar.gz"],
    ["aarch64-pc-windows-msvc", "win-arm64.zip"],
    ["x86_64-pc-windows-msvc", "win-x64.zip"],
    ["x86_64-pc-windows-gnu", "win-x64.zip"],
  ];
  for (const [target, suffix] of targets) {
    const { url, hash, windows } = distribution(target);
    assert.equal(url, "https://nodejs.org/dist/v" + version + "/node-v" + version + "-" + suffix);
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.equal(windows, suffix.endsWith(".zip"));
  }
  assert.throws(() => distribution("unlisted-target"), /No pinned Node.js/);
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

test("downloaded archives are verified before publication and rechecked offline", async ({
  onTestFinished,
}) => {
  const cache = await mkdtemp(join(tmpdir(), "kipivo-node-"));
  const staging = await mkdtemp(join(cache, "stage-"));
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    await rm(cache, { recursive: true, force: true });
  });
  const download = vi.fn(async () => new Response("fixture"));
  vi.stubGlobal("fetch", download);
  const release = {
    archive: "fixture.zip",
    hash: createHash("sha256").update("fixture").digest("hex"),
    url: "https://example.test/fixture.zip",
  };
  const file = await verifiedArchive(release, cache, staging);
  assert.equal(await readFile(file, "utf8"), "fixture");
  assert.deepEqual(await readdir(staging), []);
  assert.equal(await verifiedArchive(release, cache, staging), file);
  await writeFile(file, "corrupt");
  await assert.rejects(verifiedArchive(release, cache, staging), /checksum mismatch/);
  assert.equal(download.mock.calls.length, 1);
  await rm(file);
  download.mockResolvedValueOnce(new Response("invalid"));
  await assert.rejects(verifiedArchive(release, cache, staging), /checksum mismatch/);
  await assert.rejects(readFile(file), { code: "ENOENT" });
});
