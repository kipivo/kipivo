import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const native = process.platform + "-" + process.arch;
const target = process.argv[2] ?? native;
if (!/^(darwin|linux)-(arm64|x64)$/.test(target)) throw new Error("Unsupported Pi worker target");
const platform = target.replace("-x64", "-amd64");
const folder = resolve(import.meta.dirname, "../internal/piworker/assets", platform);
const helpers = resolve(import.meta.dirname, "../apps/desktop/resources", platform, "Helpers");
const bunTarget = readFileSync(resolve(folder, "target.txt"), "utf8").trim();
const dir = resolve(folder, "build");
mkdirSync(dir, { recursive: true });
const output = resolve(dir, "worker");
// Bun signs the executable using its basename on macOS. Keep that name
// stable so rebuilding the same worker reuses the verified cache entry.
const staging = mkdtempSync(resolve(dir, ".pi-"));
const temp = resolve(staging, "worker");
try {
  const result = spawnSync(
    process.execPath,
    [
      "build",
      "--compile",
      "--minify",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      ...(native === target ? [] : ["--target=" + bunTarget]),
      resolve(import.meta.dirname, "pi-worker.ts"),
      "--outfile",
      temp,
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) throw Error("Pi worker compilation failed");
  // MyGo selects the target's resource tree and signs nested executables
  // before signing the app. Publish only complete files to both consumers.
  mkdirSync(helpers, { recursive: true });
  const helper = resolve(staging, "pi-worker");
  copyFileSync(temp, helper);
  renameSync(helper, resolve(helpers, "pi-worker"));
  renameSync(temp, output);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
