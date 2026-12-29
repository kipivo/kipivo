import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "vitest";
import manifest from "../../package.json" with { type: "json" };
import {
  EXPECTED_BUNDLE_FILES,
  verifyBundleContents,
  verifyArchiveRoot,
  verifyMacIcon,
  verifyProductionMode,
} from "./bundle-verify.js";
import { releaseFiles, releaseOutputNames } from "./release.js";
import { resolveDesktopTarget } from "./target.js";

test("macOS publishes a single installable ZIP without an extra indexed app", () => {
  for (const arch of ["arm64", "x64"]) {
    const target = resolveDesktopTarget("darwin", arch);
    const prefix = `Kipivo-${manifest.version}-macOS-${arch}`;
    assert.deepEqual(releaseOutputNames(target), [prefix + ".zip", prefix + ".release.json"]);
  }
  const windows = resolveDesktopTarget("win32", "x64");
  assert.equal(releaseOutputNames(windows)[0], "Kipivo");
});

test("Finder, the development Dock and the color tray use the same Kipivo mark", async () => {
  const icns = await readFile(new URL("../../resources/icon.icns", import.meta.url));
  const info = { CFBundleIconFile: "icon.icns", CFBundleIdentifier: "com.kipivo" };
  await verifyMacIcon(info, icns);
  for (const name of ["app", "tray"]) {
    const png = await readFile(
      new URL(`../../../../internal/nativeui/icons/${name}.png`, import.meta.url),
    );
    assert.ok(icns.includes(png), name + " should match the PNG representation in icon.icns");
  }
  await assert.rejects(verifyMacIcon({ ...info, CFBundleIconFile: "other.icns" }, icns), /icon/i);
  await assert.rejects(
    verifyMacIcon({ ...info, CFBundleIdentifier: "com.kipivo.desktop" }, icns),
    /identifier/i,
  );
  await assert.rejects(verifyMacIcon(info, icns.subarray(0, 50)), /icon/i);
});

test("the headless probe requires a successful response from the expected production version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-probe-"));
  const bin = join(dir, "Kipivo");
  const reply = `Kipivo ${manifest.version} production`;
  try {
    for (const [response, status] of [
      [reply, 0],
      [reply, 1],
      ["Kipivo 0.0.0 production", 0],
      ["development", 0],
      ["", 0],
    ]) {
      await writeFile(
        bin,
        `#!/bin/sh
test "$1" = "--verify-production" || exit 2
test -z "$MYGO_ENV" || exit 3
test "$HOME" = "$CFFIXED_USER_HOME" || exit 4
test "$#" = 1 || test "$2" = "https://signin.example.test" || exit 5
echo "${response}"
exit ${status}
`,
        { mode: 0o755 },
      );
      if (status === 0 && response === reply) {
        await verifyProductionMode(bin);
        await verifyProductionMode(bin, "https://signin.example.test");
        await assert.rejects(
          verifyProductionMode(bin, "https://wrong.example.test"),
          /login origin/,
        );
      } else await assert.rejects(verifyProductionMode(bin), /production mode and version/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the archive and its release manifest share a versioned target name", () => {
  for (const arch of ["arm64", "x64"]) {
    const prefix = `dist/Kipivo-${manifest.version}-macOS-${arch}`;
    assert.deepEqual(releaseFiles(resolveDesktopTarget("darwin", arch)), {
      zipPath: prefix + ".zip",
      manifestPath: prefix + ".release.json",
    });
  }
});

test("verifyBundleContents accepts the exact file list and rejects missing, extra, or symlinked entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "kipivo-bundle-contents-"));
  const appDir = join(root, "Kipivo.app");
  try {
    for (const relative of EXPECTED_BUNDLE_FILES) {
      const target = join(appDir, "Contents", relative);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, "ok", { mode: /^(Helpers|MacOS)\//.test(relative) ? 0o755 : 0o644 });
    }
    await verifyBundleContents(appDir);

    for (const relative of ["Helpers/kipivo-core", "MacOS/Kipivo"]) {
      const executable = join(appDir, "Contents", relative);
      await chmod(executable, 0o644);
      await assert.rejects(() => verifyBundleContents(appDir), /invalid/);
      await chmod(executable, 0o755);
    }
    const empty = join(appDir, "Contents", "Resources", "licenses", "THIRD-PARTY.txt");
    await writeFile(empty, "");
    await assert.rejects(() => verifyBundleContents(appDir), /invalid/);
    await writeFile(empty, "ok");
    const orphan = join(appDir, "orphan");
    await writeFile(orphan, "synthetic");
    await assert.rejects(() => verifyBundleContents(appDir), /unexpected/);
    await rm(orphan);
    const extra = join(appDir, "Contents", "Resources", "extra.txt");
    await writeFile(extra, "nope");
    await assert.rejects(() => verifyBundleContents(appDir), /unexpected: Resources\/extra\.txt/);
    await rm(extra);

    const removed = join(appDir, "Contents", "Helpers", "kipivo-core");
    await rm(removed);
    await assert.rejects(() => verifyBundleContents(appDir), /missing: Helpers\/kipivo-core/);

    await symlink("other", removed);
    await assert.rejects(() => verifyBundleContents(appDir), /unexpected: Helpers\/kipivo-core/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the extraction directory contains exactly one real application directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "kipivo-zip-"));
  try {
    const app = join(root, "Kipivo.app");
    await mkdir(app);
    await verifyArchiveRoot(root);
    const extra = join(root, "unexpected.txt");
    await writeFile(extra, "synthetic");
    await assert.rejects(() => verifyArchiveRoot(root), /unexpected/);
    await rm(extra);
    await rm(app, { recursive: true });
    await symlink("elsewhere", app);
    await assert.rejects(() => verifyArchiveRoot(root), /unexpected/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
