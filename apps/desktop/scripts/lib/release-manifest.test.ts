import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import {
  checkReleaseArchive,
  checkReleaseBundle,
  writeReleaseManifest,
} from "./release-manifest.js";
import { helperVersions, releaseFiles } from "./release.js";
import { resolveDesktopTarget } from "./target.js";

const target = resolveDesktopTarget("darwin", "arm64");
const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-release-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const files = releaseFiles(target, dir);
  const contents = join(dir, "Contents");
  for (const name of ["Helpers", "MacOS", "Resources"])
    await mkdir(join(contents, name), { recursive: true });
  for (const file of ["MacOS/Kipivo", "Helpers/kipivo-core"])
    await writeFile(join(contents, file), file);
  await writeFile(files.zipPath, "archive");
  await writeReleaseManifest(files, dir, target);
  return { files, dir, contents };
}

test("release metadata separates crate provenance from final binaries and contains no build paths", async (t) => {
  const { files, dir } = await fixture(t);
  const text = await readFile(files.manifestPath, "utf8");
  assert(!text.includes(dir));
  const { archive, bundle } = JSON.parse(text);
  assert.equal(archive.bytes, 7);
  assert.equal(archive.sha256, hash("archive"));
  assert.equal(bundle.worker, undefined);
  const item = bundle.helpers["kipivo-core"];
  assert.equal(item.version, helperVersions["kipivo-core"]);
  assert.equal(item.sha256, hash("Helpers/kipivo-core"));
  assert.deepEqual(item.source, { crate: "kipivo-core" });
  const expected = await checkReleaseArchive(files, target);
  await checkReleaseBundle(dir, target, expected);
});

test("rejects the wrong architecture, changed ZIP bytes and a missing sidecar before extraction", async (t) => {
  const { files } = await fixture(t);
  await assert.rejects(checkReleaseArchive(files, resolveDesktopTarget("darwin", "x64")), /target/);
  await writeFile(files.zipPath, "Archive");
  await assert.rejects(checkReleaseArchive(files, target), /archive/);
  await rm(files.manifestPath);
  await assert.rejects(checkReleaseArchive(files, target), { code: "ENOENT" });
});

test("rejects a modified signed helper file", async (t) => {
  const { files, dir, contents } = await fixture(t);
  await writeFile(join(contents, "Helpers/kipivo-core"), "different");
  await assert.rejects(
    checkReleaseBundle(dir, target, await checkReleaseArchive(files, target)),
    /packaged binaries/,
  );
});
