import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractNode } from "../../../scripts/workspace/node-runtime.mjs";

const tauri = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const cache = ".cache/node";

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
      const source = await extractNode(triple, directory, temp);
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
