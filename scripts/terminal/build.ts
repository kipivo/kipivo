import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { rustNotices, rustVersion, sha256 } from "../workspace/artifacts.js";
import { rustTriple, verifyArchitecture, verifyLinuxRelease } from "../workspace/binary.js";
import { buildRustBinary } from "../workspace/rust.js";
import { smokeTerminal } from "./smoke.js";

export const root = resolve(import.meta.dirname, "../..");
export const cli = join(root, "crates/cli");

export function terminalTarget(platform = process.platform, arch = process.arch) {
  const triple = rustTriple(platform, arch);
  const windows = platform === "win32";
  const name = ["kipivo", rustVersion, windows ? "windows" : platform, arch].join("-");
  return {
    platform,
    arch,
    triple,
    name,
    ext: windows ? ".exe" : "",
    archive: name + (windows ? ".zip" : ".tar.gz"),
  };
}

type TerminalTarget = ReturnType<typeof terminalTarget>;

export async function buildTerminal(directory: string, target: TerminalTarget) {
  await mkdir(directory, { recursive: true });
  const built = buildRustBinary("kipivo-cli", { cwd: root, release: true, target: target.triple });
  const exe = join(directory, "kipivo" + target.ext);
  await copyFile(built, exe);
  await chmod(exe, 0o755);
  verifyArchitecture(exe, target);
  return exe;
}

export async function testTerminal(exe: string) {
  const version = execFileSync(exe, ["--version"], { encoding: "utf8", timeout: 15000 }).trim();
  if (version !== "kipivo " + rustVersion) {
    throw new Error("Unexpected CLI version: " + version);
  }
  const caps = execFileSync(exe, ["capabilities"], { encoding: "utf8", timeout: 15000 }).trim();
  if (!caps.startsWith("kipivo-core/5 ")) {
    throw new Error("Unexpected CLI capabilities: " + caps);
  }
  await smokeTerminal(exe);
}

export async function archiveTerminal(stage: string, target: TerminalTarget) {
  const directory = join(stage, target.name);
  await copyFile(join(root, "docs/cli.md"), join(directory, "README.md"));
  const licenses = await rustNotices("kipivo-cli", target.triple);
  await writeFile(
    join(directory, "THIRD-PARTY.txt"),
    licenses.join("\n\n" + "=".repeat(72) + "\n\n") + "\n",
  );
  const out = join(stage, target.archive);
  const create = target.platform === "win32" ? ["-acf"] : ["-czf"];
  execFileSync("tar", [...create, out, "-C", stage, target.name], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const hash = await sha256(out);
  await writeFile(out + ".sha256", hash + "  " + target.archive + "\n");
  // Test the unpacked product, including executable bits and relative paths.
  const relocated = await mkdtemp(join(stage, "verify with spaces-"));
  execFileSync("tar", ["-xf", out, "-C", relocated]);
  const unpacked = join(relocated, target.name);
  const expected = ["README.md", "THIRD-PARTY.txt", "kipivo" + target.ext].sort();
  const entries = await readdir(unpacked, { withFileTypes: true });
  if (
    (await readdir(relocated)).length !== 1 ||
    entries.length !== expected.length ||
    entries.some((entry) => !entry.isFile() || !expected.includes(entry.name))
  )
    throw new Error("Unexpected files in the CLI archive");
  for (const name of expected) {
    if ((await sha256(join(directory, name))) !== (await sha256(join(unpacked, name))))
      throw new Error("CLI archive checksum mismatch for " + name);
  }
  const exe = join(unpacked, "kipivo" + target.ext);
  if (target.platform === "linux") verifyLinuxRelease(exe);
  await testTerminal(exe);
  return [target.name, target.archive, target.archive + ".sha256"];
}
