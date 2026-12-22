import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifiedArchive } from "../../../scripts/workspace/node-runtime.mjs";
import releases from "./tool-releases.json" with { type: "json" };

const tauri = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const cache = ".cache/tools";
const { browser, ripgrep } = releases;

// The hashes are from the upstream GitHub release assets. The matching npm tarball
// carries the Apache and bundled axe-core notices omitted from the standalone binary.
export function toolReleases(target) {
  const triple = target.replace(/-pc-windows-(gnu|gnullvm)$/, "-pc-windows-msvc");
  const entry = releases.targets[triple];
  if (!entry?.platform) throw new Error("No pinned desktop tools for " + target);
  const windows = triple.includes("-windows-");
  const folder = "ripgrep-" + ripgrep + "-" + triple;
  const archive = folder + (windows ? ".zip" : ".tar.gz");
  const notices = "agent-browser-" + browser + ".tgz";
  return {
    folder,
    suffix: windows ? ".exe" : "",
    rg: {
      archive,
      url: "https://github.com/BurntSushi/ripgrep/releases/download/" + ripgrep + "/" + archive,
      hash: entry.ripgrep,
    },
    browser: {
      archive: "agent-browser-" + browser + "-" + entry.platform,
      url:
        "https://github.com/vercel-labs/agent-browser/releases/download/v" +
        browser +
        "/agent-browser-" +
        entry.platform,
      hash: entry.browser,
    },
    notices: {
      archive: notices,
      url: "https://registry.npmjs.org/agent-browser/-/" + notices,
      hash: releases.licenseHash,
    },
  };
}

function extract(archive, files, temp) {
  if (archive.endsWith(".zip") && process.platform === "linux")
    execFileSync("unzip", ["-q", archive, ...files, "-d", temp]);
  else execFileSync("tar", ["-xf", archive, "-C", temp, ...files]);
}

async function unpack(target, directory, temp) {
  const release = toolReleases(target);
  const archive = await verifiedArchive(release.rg, directory, temp);
  const entry = release.folder + "/rg" + release.suffix;
  const license = release.folder + "/LICENSE-MIT";
  extract(archive, [entry, license], temp);
  const cli = await verifiedArchive(release.browser, directory, temp);
  // Sign and merge a copy, keeping the downloaded bytes identical for offline reuse.
  const executable = join(temp, release.folder, "agent-browser" + release.suffix);
  await copyFile(cli, executable);
  return {
    rg: join(temp, entry),
    browser: executable,
    license: await readFile(join(temp, license)),
  };
}

async function writeNotices(release, directory, temp, license) {
  const archive = await verifiedArchive(release.notices, directory, temp);
  const entries = [
    "package/LICENSE",
    "package/cli/src/native/a11y/LICENSE-axe-core.txt",
    "package/cli/src/native/a11y/LICENSE-axe-core-THIRD-PARTY.txt",
  ];
  extract(archive, entries, temp);
  const texts = await Promise.all(entries.map((entry) => readFile(join(temp, entry), "utf8")));
  const notices = join(temp, "notices");
  await writeFile(
    notices,
    ["ripgrep " + ripgrep, license, "agent-browser " + browser, ...texts].join("\n\n"),
  );
  return notices;
}

export async function withDesktopTools({ target, dev, root = tauri }, run) {
  const directory = join(root, cache);
  await mkdir(directory, { recursive: true });
  const temp = await mkdtemp(join(directory, "stage-"));
  try {
    const universal = target === "universal-apple-darwin";
    const first = universal ? "aarch64-apple-darwin" : target;
    const release = toolReleases(first);
    const files = await unpack(first, directory, temp);
    if (universal) {
      const intel = await unpack("x86_64-apple-darwin", directory, temp);
      if (!files.license.equals(intel.license)) throw new Error("Inconsistent ripgrep notices");
      for (const key of ["rg", "browser"]) {
        const output = join(temp, key);
        execFileSync("lipo", ["-create", files[key], intel[key], "-output", output]);
        files[key] = output;
      }
    }
    const notices = await writeNotices(release, directory, temp, files.license);
    const prefix = dev ? "kipivo-dev-" : "kipivo-";
    const externalBin = [];
    async function stage(file, name) {
      const base = cache + "/" + prefix + name;
      const dest = join(root, base + "-" + target + release.suffix);
      if (!release.suffix) await chmod(file, 0o755);
      await rename(file, dest);
      externalBin.push(base);
      return dest;
    }
    const rg = await stage(files.rg, "rg");
    const browserPath = await stage(files.browser, "agent-browser");
    await run({ externalBin, notices, rg, browser: browserPath });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function verifyDesktopTools(executables, temp) {
  const options = {
    cwd: temp,
    env: { PATH: "", HOME: temp, USERPROFILE: temp, SystemRoot: process.env.SystemRoot },
    encoding: "utf8",
    timeout: 15000,
    stdio: ["pipe", "pipe", "ignore"],
  };
  for (const [executable, version] of [
    [executables.rg, "ripgrep " + ripgrep],
    [executables.browser, "agent-browser " + browser],
  ]) {
    if (execFileSync(executable, ["--version"], options).split(/\s+/, 2).join(" ") !== version)
      throw new Error("Unexpected bundled tool version");
  }
  const notices = execFileSync(executables.desktop, ["--third-party-notices"], options);
  if (!notices.includes("ripgrep " + ripgrep) || !notices.includes("agent-browser " + browser))
    throw new Error("Missing bundled tool notices");
}
