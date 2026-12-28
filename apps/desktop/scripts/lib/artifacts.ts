import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat } from "node:fs/promises";
import { basename } from "node:path";
import { verifyArchitecture } from "../../../../scripts/workspace/binary.js";
import { helperVersions } from "./release.js";
import type { DesktopTarget } from "./target.js";

export async function validArtifact(file: string, { executable = false } = {}) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || !stat.size) return false;
    await access(file, constants.R_OK | (executable ? constants.X_OK : 0));
    return true;
  } catch {
    return false;
  }
}

const versionLines = new Map([["kipivo-core", "kipivo-core " + helperVersions["kipivo-core"]]]);

export function assertHelperVersion(name: string, output: string) {
  const expected = versionLines.get(name);
  const line = output.split(/\r?\n/, 1)[0]!.trim();
  if (!expected || line !== expected) throw new Error("Unexpected runtime version of " + name);
}

export async function verifyHelper(file: string, target: DesktopTarget) {
  const name = basename(file, ".exe");
  if (!(await validArtifact(file, { executable: true }))) {
    throw new Error("Missing or invalid desktop helper " + name);
  }
  verifyArchitecture(file, target);
  const output = execFileSync(file, ["--version"], {
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 64 << 10,
    env:
      target.platform === "win32"
        ? { SystemRoot: process.env.SystemRoot }
        : { PATH: "/usr/bin:/bin" },
  });
  assertHelperVersion(name, output);
}
