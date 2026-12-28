import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { publishOutputs } from "../../../scripts/workspace/publish.js";
import { extractAndVerifyBundle, verifyExtractedBundle, windowsTar } from "./lib/bundle-verify.js";
import { planRelease, runGo } from "./lib/go.js";
import { prepareReleaseInputs } from "./lib/release-inputs.js";
import { writeReleaseManifest } from "./lib/release-manifest.js";
import { readReleaseSite } from "./lib/release-site.js";
import {
  APP_EXECUTABLE_NAME as name,
  DESKTOP_HELPERS,
  MAC_BUNDLE_ID as bundleId,
  MAC_ICON,
  appVersion,
  buildNumber,
  bundleLayout,
  releaseFiles,
  releaseOutputNames,
} from "./lib/release.js";
import { resolveDesktopTarget } from "./lib/target.js";
import { writeNotices } from "./notices.js";

function buildInfoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleIdentifier</key><string>%ID%</string>
  <key>CFBundleName</key><string>%NAME%</string>
  <key>CFBundleDisplayName</key><string>%NAME%</string>
  <key>CFBundleExecutable</key><string>%NAME%</string>
  <key>CFBundleIconFile</key><string>${MAC_ICON}</string>
  <key>CFBundleVersion</key><string>%BUILD%</string>
  <key>CFBundleShortVersionString</key><string>%VERSION%</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array><string>en</string><string>zh_CN</string></array>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`
    .replaceAll("%ID%", bundleId)
    .replaceAll("%NAME%", name)
    .replaceAll("%BUILD%", String(buildNumber))
    .replaceAll("%VERSION%", appVersion);
}

function run(bin: string, args: string[]) {
  execFileSync(bin, args, { stdio: "inherit" });
}

function sign(file: string, identifier: string, entitlements?: string) {
  run("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--timestamp=none",
    "--identifier",
    identifier,
    ...(entitlements ? ["--entitlements", entitlements] : []),
    file,
  ]);
}

export async function runDesktopBundle() {
  const target = resolveDesktopTarget();
  const layout = bundleLayout(target);
  const appName = layout.directory;
  const webOrigin = readReleaseSite();

  await mkdir("dist", { recursive: true });
  const stage = await mkdtemp(resolve("dist/.stage-"));
  try {
    const inputs = await prepareReleaseInputs(stage, target);
    const app = join(stage, appName);
    const files = releaseFiles(target, stage);
    const root = join(app, layout.contents);
    for (const folder of ["Resources", "Helpers"]) {
      await mkdir(join(root, folder), { recursive: true });
    }
    if (!layout.windows) {
      await mkdir(join(root, "MacOS"));
      const info = join(root, "Info.plist");
      await writeFile(info, buildInfoPlist());
      run("/usr/bin/plutil", ["-lint", info]);
    }
    runGo(planRelease({ target, webOrigin, output: join(root, layout.host) }), {
      cwd: inputs.host,
    });
    for (const helper of DESKTOP_HELPERS) {
      const filename = layout.helper(helper);
      const file = join(root, "Helpers", filename);
      await copyFile(join(inputs.runtime, filename), file);
      if (layout.windows) continue;
      sign(file, bundleId + "." + helper);
    }
    if (!layout.windows) {
      await copyFile(join("resources", MAC_ICON), join(root, "Resources", MAC_ICON));
    }
    await writeNotices(join(root, "Resources", "licenses"), inputs);
    if (!layout.windows) sign(app, bundleId);
    await verifyExtractedBundle({ appDir: app, target, webOrigin });
    if (layout.windows) {
      run(windowsTar(), ["-a", "-c", "-f", files.zipPath, "-C", stage, appName]);
    } else {
      run("/usr/bin/ditto", [
        "-c",
        "-k",
        "--keepParent",
        "--norsrc",
        "--noextattr",
        app,
        files.zipPath,
      ]);
    }
    await writeReleaseManifest(files, app, target);
    await extractAndVerifyBundle({ directory: stage, target, webOrigin });
    const names = releaseOutputNames(target);
    await publishOutputs({ stage, destination: "dist", names });
    console.log("Built " + names.join(", "));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await runDesktopBundle();
}
