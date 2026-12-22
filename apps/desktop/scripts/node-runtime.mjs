import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractNode } from "../../../scripts/workspace/node-runtime.mjs";
import { verifyDesktopTools } from "./tool-runtime.mjs";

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

export async function verifyBundledNode(executables, agent) {
  const { desktop, node } = executables;
  const temp = await mkdtemp(join(tmpdir(), "kipivo-runtime-"));
  try {
    const { license } = await extractNode(buildTarget([]), join(tauri, cache), temp);
    const options = {
      cwd: temp,
      env: { PATH: "", SystemRoot: process.env.SystemRoot },
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 15_000,
    };
    const notice = execFileSync(desktop, ["--node-license"], options);
    if (!notice.length || !notice.equals(await readFile(license)))
      throw new Error("Embedded Node.js license does not match the pinned distribution");

    // Printing the version does not start V8. Exercise a real, offline agent request.
    const script = join(temp, "agent.mjs");
    await copyFile(agent, script);
    const response = execFileSync(node, [script, "settings", join(temp, "profile")], {
      ...options,
      encoding: "utf8",
      input: JSON.stringify({ type: "list" }),
    });
    if (response.trim() !== "[]") throw new Error("Unexpected bundled agent settings response");
    verifyDesktopTools(executables, temp);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function withBundledNode({ name, target, root = tauri }, build) {
  const directory = join(root, cache);
  await mkdir(directory, { recursive: true });
  const temp = await mkdtemp(join(directory, "stage-"));
  try {
    const universal = target === "universal-apple-darwin";
    const targets = universal ? ["aarch64-apple-darwin", "x86_64-apple-darwin"] : [target];
    const binaries = [];
    let license;
    for (const triple of targets) {
      const source = await extractNode(triple, directory, temp);
      if (license && !(await readFile(license)).equals(await readFile(source.license)))
        throw new Error("Universal Node.js distributions have different licenses");
      license = source.license;
      const binary = join(directory, name + "-" + triple + (source.windows ? ".exe" : ""));
      if (!source.windows) await chmod(source.binary, 0o755);
      await rename(source.binary, binary);
      binaries.push(binary);
    }
    if (universal) {
      const output = join(temp, name);
      execFileSync("lipo", ["-create", ...binaries, "-output", output]);
      await rename(output, join(directory, name + "-" + target));
    }
    // Rust embeds the notice while staging is alive. Only the executable is a Tauri sidecar.
    await build({ bundle: { externalBin: [cache + "/" + name] }, license });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
