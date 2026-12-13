// Build a native app with its matching CLI, Node and Runner. Never package the developer's home.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
const app = join(root, "apps/desktop"),
  native = join(app, "src-tauri");
const debug = process.argv.includes("--debug");
const run = (bin, args, cwd = root) => execFileSync(bin, args, { cwd, stdio: "inherit" });
if (process.platform !== "darwin") throw Error("The app bundle recipe currently targets macOS");
if (Number(process.versions.node.split(".")[0]) !== 24) throw Error("Use Node 24");
run("pnpm", ["--filter", "cli...", "build"]);
run("cargo", ["build", "--bin", "kipivod", ...(debug ? [] : ["--release"])]);
run("pnpm", ["stage:sidecars", ...(debug ? ["--debug"] : [])]);
mkdirSync(join(native, "target"), { recursive: true });
const dir = mkdtempSync(join(native, "target/cli-bundle-"));
try {
  const cli = join(dir, "cli");
  run("pnpm", [
    "--config.node-linker=hoisted",
    "--filter",
    "cli",
    "deploy",
    "--legacy",
    "--prod",
    cli,
  ]);
  for (const file of [
    ...readdirSync(cli).filter((name) => !["package.json", "dist", "node_modules"].includes(name)),
    "node_modules/.bin",
    "node_modules/.modules.yaml",
    "node_modules/.pnpm",
  ])
    rmSync(join(cli, file), { recursive: true, force: true });
  run(process.execPath, [join(cli, "dist/index.js"), "--help"], dir);
  const config = {
    bundle: { externalBin: ["binaries/node", "binaries/kipivod"], resources: { [cli]: "cli/" } },
  };
  run(
    "pnpm",
    [
      "dlx",
      "@tauri-apps/cli@2.13.0",
      "build",
      "--ci",
      "--bundles",
      "app",
      "--config",
      JSON.stringify(config),
      ...process.argv.slice(2),
    ],
    app,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
