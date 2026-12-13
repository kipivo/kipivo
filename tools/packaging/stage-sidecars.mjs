import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tauriDir = path.join(repoRoot, "apps/desktop/src-tauri");
const binariesDir = path.join(tauriDir, "binaries");

function detectTargetTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const match = out.match(/^host:\s+(.+)$/m);
  if (!match?.[1]) {
    throw new Error("Could not detect Rust target triple from `rustc -vV`");
  }
  return match[1].trim();
}

function main() {
  const triple = process.env.TAURI_TARGET_TRIPLE ?? detectTargetTriple();
  const isWindows = triple.includes("windows");
  const ext = isWindows ? ".exe" : "";

  // 1. Verify macOS Hardened Runtime + JIT entitlements & Tauri config
  const entitlementsPath = path.join(tauriDir, "entitlements.plist");
  if (!fs.existsSync(entitlementsPath)) {
    throw new Error(`Missing macOS entitlements plist: ${entitlementsPath}`);
  }
  const plist = fs.readFileSync(entitlementsPath, "utf8");
  for (const requiredKey of [
    "com.apple.security.cs.allow-jit",
    "com.apple.security.cs.allow-unsigned-executable-memory",
    "com.apple.security.network.client",
  ]) {
    if (!plist.includes(requiredKey)) {
      throw new Error(`entitlements.plist missing required key: ${requiredKey}`);
    }
  }

  const tauriConfPath = path.join(tauriDir, "tauri.conf.json");
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
  if (!tauriConf.bundle?.macOS?.hardenedRuntime) {
    throw new Error("tauri.conf.json must enable bundle.macOS.hardenedRuntime");
  }

  // 2. Locate compiled kipivod binary (release preferred, debug fallback)
  const releaseBin = path.join(repoRoot, "target/release", `kipivod${ext}`);
  const debugBin = path.join(repoRoot, "target/debug", `kipivod${ext}`);
  const sourceRunner =
    !process.argv.includes("--debug") && fs.existsSync(releaseBin) ? releaseBin : debugBin;
  if (!fs.existsSync(sourceRunner)) {
    throw new Error(
      `kipivod binary not found at ${releaseBin} or ${debugBin}. Run \`cargo build --bin kipivod\` first.`,
    );
  }

  fs.mkdirSync(binariesDir, { recursive: true });

  const stagedRunner = path.join(binariesDir, `kipivod-${triple}${ext}`);
  fs.copyFileSync(sourceRunner, stagedRunner);
  if (!isWindows) fs.chmodSync(stagedRunner, 0o755);

  const stagedNode = path.join(binariesDir, `node-${triple}${ext}`);
  fs.copyFileSync(process.execPath, stagedNode);
  if (!isWindows) fs.chmodSync(stagedNode, 0o755);

  console.log(
    JSON.stringify(
      {
        ok: true,
        targetTriple: triple,
        stagedRunner,
        stagedNode,
        entitlementsVerified: true,
      },
      null,
      2,
    ),
  );
}

main();
