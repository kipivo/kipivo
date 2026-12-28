import { lstat, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sha256 } from "../../../../scripts/workspace/artifacts.js";
import {
  type ReleaseFiles,
  type HelperName,
  bundleLayout,
  DESKTOP_HELPERS,
  appVersion,
  buildNumber,
  helperVersions,
} from "./release.js";
import type { DesktopTarget } from "./target.js";

async function describe(file: string) {
  const stat = await lstat(file);
  if (!stat.isFile() || !stat.size) throw new Error("Invalid release file " + basename(file));
  return { name: basename(file), bytes: stat.size, sha256: await sha256(file) };
}

type HelperRecord = Awaited<ReturnType<typeof describe>> & {
  version: string;
  source: { crate: HelperName };
};

async function describeBundle(appDir: string, target: DesktopTarget) {
  const layout = bundleLayout(target);
  const contents = join(appDir, layout.contents);
  const helpers: Partial<Record<HelperName, HelperRecord>> = {};
  for (const name of DESKTOP_HELPERS) {
    helpers[name] = {
      version: helperVersions[name],
      source: { crate: name },
      ...(await describe(join(contents, "Helpers", layout.helper(name)))),
    };
  }
  return {
    host: await describe(join(contents, layout.host)),
    helpers,
  };
}

async function releaseHeader(zipPath: string, target: DesktopTarget) {
  return {
    schemaVersion: 1,
    version: appVersion,
    buildNumber,
    target: target.rustTriple,
    archive: await describe(zipPath),
  };
}

// Hash the staged binaries after stripping and signing. Store the result beside
// the ZIP so it can cover the archive itself without changing its contents.
export async function writeReleaseManifest(
  { zipPath, manifestPath }: ReleaseFiles,
  appDir: string,
  target: DesktopTarget,
) {
  const record = {
    ...(await releaseHeader(zipPath, target)),
    bundle: await describeBundle(appDir, target),
  };
  await writeFile(manifestPath, JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
}

// Never take paths from the sidecar. Check the archive before extraction and
// compare the extracted bytes with the original staged app before execution.
export async function checkReleaseArchive(
  { zipPath, manifestPath }: ReleaseFiles,
  target: DesktopTarget,
): Promise<unknown> {
  const { bundle, ...header } = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!bundle || !isDeepStrictEqual(header, await releaseHeader(zipPath, target))) {
    throw new Error("Release manifest does not match archive, version or target");
  }
  return bundle;
}

export async function checkReleaseBundle(appDir: string, target: DesktopTarget, expected: unknown) {
  if (!isDeepStrictEqual(expected, await describeBundle(appDir, target))) {
    throw new Error("Release manifest does not match packaged binaries or pinned inputs");
  }
}
