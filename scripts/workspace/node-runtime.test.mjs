import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodeTypes from "@types/node/package.json" with { type: "json" };
import { test, vi } from "vitest";
import workspace from "../../package.json" with { type: "json" };
import { distribution, verifiedArchive } from "./node-runtime.mjs";

const tools = await readFile(new URL("../../mise.toml", import.meta.url), "utf8");
const version = tools.match(/^node = "([^"]+)"/m)[1];

test("the workspace, runtime and Node types follow the pinned Node.js major", () => {
  const major = version.split(".")[0];
  assert.equal(workspace.engines.node, `${major}.x`);
  assert.equal(process.versions.node.split(".")[0], major);
  assert.equal(nodeTypes.version.split(".")[0], major);
});

test("installer runtimes follow the workspace version and target architecture", () => {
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
