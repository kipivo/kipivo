import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const native = process.platform + "-" + process.arch;
const target = process.argv[2] ?? native;
if (!/^(darwin|linux)-(arm64|x64)$/.test(target)) throw new Error("Unsupported Pi worker target");
const folder = resolve(
  import.meta.dirname,
  "../internal/piworker/assets",
  target.replace("-x64", "-amd64"),
);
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
  renameSync(temp, output);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
