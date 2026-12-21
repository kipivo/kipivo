import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractNode } from "../../../scripts/workspace/node-runtime.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const launcher = `#!/bin/sh
set -eu
executable=$(readlink -f -- "$0")
directory=\${executable%/*}
exec "$directory/bin/node" "$directory/kipivo.mjs" "$@"
`;

export function linuxTarget(arch) {
  if (arch === "arm64") return "aarch64-unknown-linux-gnu";
  if (arch === "x64") return "x86_64-unknown-linux-gnu";
  throw new Error("Choose arm64 or x64 for the Linux CLI.");
}

export async function stage(directory, runtime, dist) {
  await mkdir(join(directory, "bin"), { recursive: true });
  const binary = join(directory, "bin/node");
  await copyFile(runtime.binary, binary);
  await chmod(binary, 0o755);
  await copyFile(runtime.license, join(directory, "bin/LICENSE"));
  for (const file of ["kipivo.mjs", "THIRD_PARTY_NOTICES.md"])
    await copyFile(join(dist, file), join(directory, file));
  await copyFile(join(root, "docs/cli.md"), join(directory, "README.md"));
  await writeFile(join(directory, "kipivo"), launcher, { mode: 0o755 });
}

async function bundle(arch) {
  const target = linuxTarget(arch);
  const output = join(root, "target/cli");
  const cache = join(output, ".cache");
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, "stage-"));
  try {
    const runtime = await extractNode(target, cache, temp);
    const name = "kipivo-linux-" + arch;
    const archive = name + ".tar.gz";
    await stage(join(temp, name), runtime, join(root, "apps/cli/dist"));
    // Keep build-host extended attributes out of the Linux archive.
    execFileSync("tar", ["--format=ustar", "-czf", join(temp, archive), "-C", temp, name], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    await rename(join(temp, archive), join(output, archive));
    console.log("Created " + join(output, archive));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  for (const arch of args.length ? args : [process.arch]) await bundle(arch);
}
