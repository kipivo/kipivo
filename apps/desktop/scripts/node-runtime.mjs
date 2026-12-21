import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const tauri = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const cache = ".cache/node";
const version = "24.24.0";

// Pinned from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.
// Use the target distribution, never a possibly dynamically linked build-host Node.
const archives = new Map([
  [
    "aarch64-apple-darwin",
    ["darwin-arm64", "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"],
  ],
  [
    "x86_64-apple-darwin",
    ["darwin-x64", "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"],
  ],
  [
    "aarch64-unknown-linux-gnu",
    ["linux-arm64", "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8"],
  ],
  [
    "x86_64-unknown-linux-gnu",
    ["linux-x64", "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"],
  ],
  [
    "x86_64-unknown-linux-musl",
    ["linux-x64-musl", "d1925d6e631a2182b4982b0fd694e4e8a5aedee3dae26c82d5f47b13acc616b6"],
  ],
  [
    "aarch64-pc-windows-msvc",
    ["win-arm64", "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f"],
  ],
  [
    "x86_64-pc-windows-msvc",
    ["win-x64", "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"],
  ],
]);

export function buildTarget(args, fallback = process.env.CARGO_BUILD_TARGET) {
  for (const [index, arg] of args.entries()) {
    if (arg === "--") break;
    if (arg === "-t" || arg === "--target") {
      if (!args[index + 1]) throw new Error("Missing desktop target");
      return args[index + 1];
    }
    if (arg.startsWith("--target=")) return arg.slice("--target=".length);
    if (arg.startsWith("-t")) return arg.slice(2).replace(/^=/, "");
  }
  return fallback || execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
}

export function distribution(target) {
  const entry = archives.get(target.replace(/-pc-windows-(gnu|gnullvm)$/, "-pc-windows-msvc"));
  if (!entry) throw new Error("No pinned Node.js distribution for " + target);
  const [platform, hash] = entry;
  const windows = platform.startsWith("win-");
  const folder = "node-v" + version + "-" + platform;
  const archive = folder + (windows ? ".zip" : ".tar.gz");
  return {
    folder,
    archive,
    hash,
    windows,
    url: "https://nodejs.org/dist/v" + version + "/" + archive,
  };
}

async function verify(file, hash) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== hash)
    throw new Error("Node.js checksum mismatch. Remove " + file + " and rebuild.");
}

export async function verifiedArchive(release, directory, temp) {
  const file = join(directory, release.archive);
  try {
    await verify(file, release.hash);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    console.log("Downloading " + release.archive);
    const response = await fetch(release.url, {
      redirect: "error",
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok || !response.body)
      throw new Error("Node.js download failed with HTTP " + response.status);
    const pending = join(temp, release.archive);
    await pipeline(response.body, createWriteStream(pending, { flags: "wx" }));
    await verify(pending, release.hash);
    await rename(pending, file);
  }
  return file;
}

async function extract(target, directory, temp) {
  const release = distribution(target);
  const file = await verifiedArchive(release, directory, temp);
  const binary = release.folder + (release.windows ? "/node.exe" : "/bin/node");
  const license = release.folder + "/LICENSE";
  // Windows ships libarchive's tar, which can read zip archives too.
  if (release.windows && process.platform === "linux")
    execFileSync("unzip", ["-q", file, binary, license, "-d", temp]);
  else execFileSync("tar", ["-xf", file, "-C", temp, binary, license]);
  return { binary: join(temp, binary), license: join(temp, license), windows: release.windows };
}

// Printing the version does not start V8. Exercise a real, offline agent request.
export async function verifyBundledNode(executable, agent) {
  const temp = await mkdtemp(join(tmpdir(), "kipivo-runtime-"));
  try {
    const script = join(temp, "agent.mjs");
    await copyFile(agent, script);
    const response = execFileSync(executable, [script, "settings", join(temp, "profile")], {
      cwd: temp,
      env: { PATH: "", SystemRoot: process.env.SystemRoot },
      encoding: "utf8",
      input: JSON.stringify({ type: "list" }),
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 15_000,
    });
    if (response.trim() !== "[]") throw new Error("Unexpected bundled agent settings response");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function bundleNode(name, target) {
  const directory = join(tauri, cache);
  await mkdir(directory, { recursive: true });
  const temp = await mkdtemp(join(directory, "stage-"));
  try {
    const universal = target === "universal-apple-darwin";
    const targets = universal ? ["aarch64-apple-darwin", "x86_64-apple-darwin"] : [target];
    const binaries = [];
    const base = cache + "/" + name;
    const license = base + ".LICENSE";
    for (const triple of targets) {
      const source = await extract(triple, directory, temp);
      const binary = join(directory, name + "-" + triple + (source.windows ? ".exe" : ""));
      if (!source.windows) await chmod(source.binary, 0o755);
      await rename(source.binary, binary);
      if (!binaries.length) await rename(source.license, join(tauri, license));
      binaries.push(binary);
    }
    if (universal) {
      const output = join(temp, name);
      execFileSync("lipo", ["-create", ...binaries, "-output", output]);
      await rename(output, join(directory, name + "-" + target));
    }
    return { externalBin: [base], resources: { [license]: "licenses/node/LICENSE" } };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
