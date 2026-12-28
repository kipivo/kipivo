import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { posix, join, resolve, relative, sep } from "node:path";
import { verifyArchitecture } from "../../../../scripts/workspace/binary.js";
import { validArtifact, verifyHelper } from "./artifacts.js";
import { testPackagedService } from "./desktop-tests.js";
import { assertGoBuildInfo, readGoModVersion } from "./go-build-info.js";
import { type GoEnvironment, planWindowsIcon, readGoBuildInfo, runGo } from "./go.js";
import { checkReleaseArchive, checkReleaseBundle } from "./release-manifest.js";
import {
  bundleLayout,
  APP_EXECUTABLE_NAME,
  DESKTOP_HELPERS,
  MAC_BUNDLE_ID,
  MAC_ICON,
  appVersion,
  buildNumber,
  releaseFiles,
} from "./release.js";
import { resolveDesktopTarget } from "./target.js";

type Verification = GoEnvironment & { webOrigin?: string; goModVersion?: string };
export interface ExtractedApp {
  appDir: string;
  home: string;
}
type Extraction = Verification & {
  directory?: string;
  exercise?(app: ExtractedApp): Promise<void>;
};

export function windowsTar() {
  const root = process.env.SystemRoot;
  if (!root) throw new Error("Windows archive handling requires SystemRoot");
  return join(root, "System32", "tar.exe");
}

// Keep this list explicit so new data or helper files require a release review.
const macLayout = bundleLayout({ platform: "darwin" });
export const EXPECTED_BUNDLE_FILES = Object.freeze(bundleFiles(macLayout));

function bundleFiles(layout: ReturnType<typeof bundleLayout>) {
  return [
    ...DESKTOP_HELPERS.map((name) => "Helpers/" + layout.helper(name)),
    layout.host,
    "Resources/licenses/THIRD-PARTY.txt",
    ...(layout.windows
      ? []
      : ["Info.plist", "Resources/" + MAC_ICON, "_CodeSignature/CodeResources"]),
  ];
}

export async function verifyMacIcon(
  info: { CFBundleIconFile?: unknown; CFBundleIdentifier?: unknown },
  icon: Buffer,
) {
  if (info.CFBundleIdentifier !== MAC_BUNDLE_ID)
    throw new Error("Unexpected macOS bundle identifier");
  if (info.CFBundleIconFile !== MAC_ICON) throw new Error("Unexpected macOS application icon name");
  const source = await readFile(new URL("../../resources/" + MAC_ICON, import.meta.url));
  if (
    icon.length < 8 ||
    icon.toString("ascii", 0, 4) !== "icns" ||
    icon.readUInt32BE(4) !== icon.length ||
    !icon.equals(source)
  ) {
    throw new Error("Invalid or mismatched Kipivo application icon");
  }
}

async function requireOnlyDirectory(parent: string, name: string) {
  const entries = await readdir(parent, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0]?.isDirectory() || entries[0].name !== name) {
    throw new Error("Bundle contents mismatch (unexpected entries, expected only " + name + ")");
  }
}

export async function verifyArchiveRoot(root: string, layout = macLayout) {
  await requireOnlyDirectory(root, layout.directory);
}

export async function verifyBundleContents(appDir: string, layout = macLayout) {
  if (layout.contents) await requireOnlyDirectory(appDir, layout.contents);
  const root = join(appDir, layout.contents);
  const expected = new Set(bundleFiles(layout));
  const allowedDirectories = new Set<string>();
  for (const name of expected) {
    for (let dir = posix.dirname(name); dir !== "."; dir = posix.dirname(dir))
      allowedDirectories.add(dir);
  }
  const unexpected = [];
  const invalid = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    const file = join(entry.parentPath, entry.name);
    const name = relative(root, file).split(sep).join("/");
    if (entry.isDirectory() && allowedDirectories.has(name)) continue;
    if (!entry.isFile() || !expected.delete(name)) {
      unexpected.push(name);
      continue;
    }
    const executable = name.startsWith("Helpers/") || name === layout.host;
    if (!(await validArtifact(file, { executable }))) invalid.push(name);
  }
  const parts = [];
  if (unexpected.length) parts.push("unexpected: " + unexpected.sort().join(", "));
  if (expected.size) parts.push("missing: " + [...expected].sort().join(", "));
  if (invalid.length) parts.push("invalid: " + invalid.sort().join(", "));
  if (parts.length) throw new Error("Bundle contents mismatch (" + parts.join("; ") + ")");
}

export function verifyStrippedGoHost(binary: string) {
  const defined = execFileSync("/usr/bin/nm", ["-U", binary], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
  if (defined.length > 0) {
    throw new Error("Packaged Go host still contains defined symbol table entries (missing -s)");
  }
  const loadCommands = execFileSync("/usr/bin/otool", ["-l", binary], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (/segname __DWARF\b/.test(loadCommands)) {
    throw new Error("Packaged Go host still contains a __DWARF debug segment (missing -w)");
  }
}

// Go omits the production linker assignment from the stripped build info.
// Ask the actual host before it opens a window, with no inherited MyGo settings.
export async function verifyProductionMode(bin: string, webOrigin?: string) {
  const home = await mkdtemp(join(tmpdir(), "kipivo-production-"));
  try {
    const args = ["--verify-production"];
    if (webOrigin !== undefined) args.push(webOrigin);
    const result = spawnSync(resolve(bin), args, {
      cwd: home,
      env:
        process.platform === "win32"
          ? {
              USERPROFILE: home,
              HOME: home,
              SystemRoot: process.env.SystemRoot,
              TEMP: home,
              TMP: home,
            }
          : { HOME: home, CFFIXED_USER_HOME: home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 8000,
      killSignal: "SIGKILL",
    });
    if (result.error) throw result.error;
    const expected = `${APP_EXECUTABLE_NAME} ${appVersion} production`;
    if (result.status !== 0 || result.stdout.trim() !== expected) {
      throw new Error(
        "Desktop host did not confirm the expected production mode and version or login origin",
      );
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export async function verifyExtractedBundle({
  appDir,
  expectedBundle,
  webOrigin,
  target = resolveDesktopTarget(),
  goModVersion,
  baseEnv = process.env,
}: Verification & { appDir: string; expectedBundle?: unknown }) {
  const resolvedGoModVersion = goModVersion ?? (await readGoModVersion());
  const layout = bundleLayout(target);
  const root = join(appDir, layout.contents);
  if (!layout.windows)
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", appDir], {
      stdio: "inherit",
    });
  await verifyBundleContents(appDir, layout);
  console.log("Verified packaged file list");
  if (expectedBundle) {
    await checkReleaseBundle(appDir, target, expectedBundle);
    console.log("Verified release manifest and packaged file checksums");
  }

  if (!layout.windows) {
    const info = JSON.parse(
      execFileSync(
        "/usr/bin/plutil",
        ["-convert", "json", "-o", "-", join(appDir, "Contents", "Info.plist")],
        { encoding: "utf8" },
      ),
    );
    if (
      info.CFBundleShortVersionString !== appVersion ||
      info.CFBundleVersion !== String(buildNumber)
    )
      throw new Error("Unexpected desktop version or build number in Info.plist");
    await verifyMacIcon(info, await readFile(join(root, "Resources", MAC_ICON)));
    console.log("Verified macOS application identity and icon");
  }
  const bin = join(root, layout.host);
  verifyArchitecture(bin, target, { gui: true });
  if (layout.windows) {
    runGo(planWindowsIcon("verify", bin, { baseEnv }));
    console.log("Verified Windows application icon group");
  }
  for (const helper of DESKTOP_HELPERS) {
    await verifyHelper(join(root, "Helpers", layout.helper(helper)), target);
  }
  console.log("Verified executable architectures and helper versions");
  const buildInfo = readGoBuildInfo(bin, { target, baseEnv });
  assertGoBuildInfo({ buildInfo, goModVersion: resolvedGoModVersion, target });
  console.log("Verified packaged Go target and build settings");
  if (!layout.windows) {
    verifyStrippedGoHost(bin);
    console.log("Verified stripped host symbols");
  }
  await verifyProductionMode(bin, webOrigin);
  console.log("Verified MyGo production mode and desktop version");
}

export async function extractAndVerifyBundle({
  directory,
  webOrigin,
  exercise,
  target = resolveDesktopTarget(),
  goModVersion,
  baseEnv = process.env,
}: Extraction) {
  const files = releaseFiles(target, directory);
  const expectedBundle = await checkReleaseArchive(files, target);
  const home = await mkdtemp(join(tmpdir(), "kipivo-verify-bundle-"));
  try {
    const layout = bundleLayout(target);
    if (layout.windows)
      execFileSync(windowsTar(), ["-xf", resolve(files.zipPath), "-C", home], { stdio: "inherit" });
    else execFileSync("/usr/bin/ditto", ["-x", "-k", files.zipPath, home], { stdio: "inherit" });
    await verifyArchiveRoot(home, layout);
    const appDir = join(home, layout.directory);
    await verifyExtractedBundle({
      appDir,
      expectedBundle,
      webOrigin,
      target,
      goModVersion,
      baseEnv,
    });
    testPackagedService({ appDir, target, baseEnv });
    await exercise?.({ appDir, home });
    return files;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
