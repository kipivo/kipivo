import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "vitest";
import { verifyArchitecture } from "../../../../scripts/workspace/binary.js";
import { verifyArchiveRoot, verifyBundleContents } from "./bundle-verify.js";
import { planRelease, planWindowsIcon } from "./go.js";
import {
  writeReleaseManifest,
  checkReleaseArchive,
  checkReleaseBundle,
} from "./release-manifest.js";
import { bundleLayout, releaseFiles } from "./release.js";
import { resolveDesktopTarget } from "./target.js";

const target = resolveDesktopTarget("win32", "x64");
const layout = bundleLayout(target);

test("the Windows logo tool uses the shared image in an isolated Go environment", () => {
  for (const action of ["build", "verify"] as const) {
    const file = action === "build" ? "staged host/icon_windows_amd64.syso" : "app/Kipivo.exe";
    const plan = planWindowsIcon(action, file, {
      target,
      baseEnv: { MYGO_GENERATE: "bad", APP_URL: "bad", GOFLAGS: "bad" },
    });
    assert.deepEqual(plan.args, [
      "run",
      "-trimpath",
      "-buildvcs=false",
      "./scripts/winicon",
      action,
      "../../internal/nativeui/icons/app.png",
      file,
    ]);
    assert.equal(plan.env.CGO_ENABLED, "0");
    assert.equal(plan.env.GOFLAGS, "");
    assert.equal(plan.env.MYGO_GENERATE, "");
    assert.equal(plan.env.APP_URL, undefined);
  }
});

async function work(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-windows-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("Windows packages use a GUI host and one portable directory with native helpers", async (t) => {
  const dir = await work(t);
  const extracted = join(dir, "extracted");
  const app = join(extracted, "Kipivo");
  const { args, env } = planRelease({ target, output: join(app, layout.host) });
  assert.ok(args.some((flag) => flag.includes("-H=windowsgui")));
  assert.equal(env.GOOS, "windows");
  assert.equal(env.GOARCH, "amd64");
  assert.equal(env.CGO_ENABLED, "0");
  assert.equal(target.rustTriple, "x86_64-pc-windows-msvc");
  for (const name of [
    "Kipivo.exe",
    "Helpers/kipivo-core.exe",
    "Resources/licenses/THIRD-PARTY.txt",
  ]) {
    const file = join(app, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, name, { mode: 0o755 });
  }
  await verifyArchiveRoot(extracted, layout);
  await verifyBundleContents(app, layout);
  const files = releaseFiles(target, dir);
  assert.match(files.zipPath, /-Windows-x64\.zip$/);
  await writeFile(files.zipPath, "archive");
  await writeReleaseManifest(files, app, target);
  const record = await checkReleaseArchive(files, target);
  assert.partialDeepStrictEqual(record, {
    helpers: { "kipivo-core": { name: "kipivo-core.exe" } },
  });
  await checkReleaseBundle(app, target, record);
  await writeFile(join(app, ".env"), "unexpected");
  await assert.rejects(verifyBundleContents(app, layout), /unexpected/);
});

test("Windows checks reject a truncated, wrong-machine or console-mode desktop host", async (t) => {
  const file = join(await work(t), "host.exe");
  const binary = Buffer.alloc(160);
  binary.write("MZ");
  binary.writeUInt32LE(64, 60);
  binary.write("PE", 64);
  binary.writeUInt16LE(0x8664, 68);
  binary.writeUInt16LE(0x20b, 88);
  binary.writeUInt16LE(2, 156);
  const check = () => verifyArchitecture(file, target, { gui: true });
  await writeFile(file, binary);
  check();
  await writeFile(file, binary.subarray(0, 80));
  assert.throws(check, /Windows x64/);
  binary.writeUInt16LE(3, 156);
  await writeFile(file, binary);
  verifyArchitecture(file, target);
  assert.throws(check, /GUI/);
  binary.writeUInt16LE(0xaa64, 68);
  await writeFile(file, binary);
  assert.throws(() => verifyArchitecture(file, target), /Windows x64/);
});
