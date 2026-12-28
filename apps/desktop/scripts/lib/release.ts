import { basename, join } from "node:path";
import { rustVersion } from "../../../../scripts/workspace/artifacts.js";
import manifest from "../../package.json" with { type: "json" };
import release from "../release.json" with { type: "json" };
import type { DesktopTarget } from "./target.js";

export const appVersion = manifest.version;
export const buildNumber = release.buildNumber;
if (!/^\d+\.\d+\.\d+$/.test(appVersion) || !Number.isSafeInteger(buildNumber) || buildNumber < 1)
  throw new Error("Invalid desktop version or build number");

export const helperVersions = Object.freeze({ "kipivo-core": rustVersion });
export type HelperName = keyof typeof helperVersions;
export type ReleaseFiles = ReturnType<typeof releaseFiles>;
export const DESKTOP_HELPERS = Object.freeze(Object.keys(helperVersions) as HelperName[]);
export const APP_EXECUTABLE_NAME = "Kipivo";
export const MAC_BUNDLE_ID = "com.kipivo";
export const MAC_ICON = "icon.icns";
export function bundleLayout(target: { platform: NodeJS.Platform }) {
  const windows = target.platform === "win32";
  return {
    windows,
    directory: APP_EXECUTABLE_NAME + (windows ? "" : ".app"),
    contents: windows ? "" : "Contents",
    host: windows ? APP_EXECUTABLE_NAME + ".exe" : "MacOS/" + APP_EXECUTABLE_NAME,
    helper: (name: HelperName) => name + (windows ? ".exe" : ""),
  };
}

export function releaseFiles(target: DesktopTarget, directory = "dist") {
  const prefix = join(directory, `Kipivo-${appVersion}-${target.zipTag}`);
  return { zipPath: prefix + ".zip", manifestPath: prefix + ".release.json" };
}

// Finder can register every loose .app in a checkout as a second installation.
// Keep the signed macOS app in the ZIP. Windows retains its portable directory.
export function releaseOutputNames(target: DesktopTarget) {
  const layout = bundleLayout(target);
  const files = releaseFiles(target);
  const archives = [basename(files.zipPath), basename(files.manifestPath)];
  return layout.windows ? [layout.directory, ...archives] : archives;
}
