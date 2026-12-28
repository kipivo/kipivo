import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { bumpBuild } from "./bump-build.js";

test("only a valid release build number is advanced and dry runs leave the file untouched", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-version-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "release.json");
  await writeFile(file, '{"buildNumber":2}');
  assert.deepEqual(await bumpBuild(file, true), { buildNumber: 3 });
  assert.equal(await readFile(file, "utf8"), '{"buildNumber":2}');
  assert.deepEqual(await bumpBuild(file, false), { buildNumber: 3 });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { buildNumber: 3 });
  for (const buildNumber of [null, 0, -1, 1.5, "1", Number.MAX_SAFE_INTEGER]) {
    const raw = JSON.stringify({ buildNumber });
    await writeFile(file, raw);
    await assert.rejects(bumpBuild(file, false), /Invalid desktop build number/);
    assert.equal(await readFile(file, "utf8"), raw);
  }
});

test("a competing writer keeps its claim and a failed bump releases its own", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-build-lock-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "release.json");
  await writeFile(file, '{"buildNumber":8,"channel":"dev"}');
  await writeFile(file + ".pending", "other writer");
  await assert.rejects(bumpBuild(file, false), { code: "EEXIST" });
  assert.deepEqual(await bumpBuild(file, true), { buildNumber: 9, channel: "dev" });
  assert.equal(await readFile(file + ".pending", "utf8"), "other writer");
  await rm(file + ".pending");
  await writeFile(file, "{");
  await assert.rejects(bumpBuild(file, false), SyntaxError);
  await assert.rejects(readFile(file + ".pending"), { code: "ENOENT" });
  await writeFile(file, '{"buildNumber":8}');
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => bumpBuild(file, false)));
  const written = results.filter((result) => result.status === "fulfilled");
  assert.ok(written.length > 0);
  assert.equal(JSON.parse(await readFile(file, "utf8")).buildNumber, 8 + written.length);
});
