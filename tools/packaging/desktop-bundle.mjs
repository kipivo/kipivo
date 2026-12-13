// Build a native app with its matching CLI, Node and Runner. Never package the developer's home.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
const app = join(root, "apps/desktop"),
  native = join(app, "src-tauri");
const debug = process.argv.includes("--debug");
const run = (bin, args, cwd = root) => execFileSync(bin, args, { cwd, stdio: "inherit" });
const windows = process.platform === "win32";
if (!windows && process.platform !== "darwin")
  throw Error("Use Windows or macOS for native bundles");
// Windows cannot spawn pnpm.cmd directly. Reuse the package manager that started the script.
function pnpm(args, cwd = root) {
  if (!windows) return run("pnpm", args, cwd);
  const cli = process.env.npm_execpath;
  if (!cli) throw Error("Run pnpm --filter desktop build:bundle");
  if (/\.[cm]?js$/i.test(cli)) return run(process.execPath, [cli, ...args], cwd);
  return run(cli, args, cwd);
}
if (Number(process.versions.node.split(".")[0]) !== 24) throw Error("Use Node 24");
pnpm(["--filter", "cli...", "--filter", "desktop^...", "build"]);
run("cargo", ["build", "--locked", "--bin", "kipivod", ...(debug ? [] : ["--release"])]);
pnpm(["stage:sidecars", ...(debug ? ["--debug"] : [])]);
mkdirSync(join(native, "target"), { recursive: true });
const dir = mkdtempSync(join(native, "target/cli-bundle-"));
try {
  const cli = join(dir, "cli");
  pnpm(["--config.node-linker=hoisted", "--filter", "cli", "deploy", "--legacy", "--prod", cli]);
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
  const configPath = join(dir, "bundle.json");
  writeFileSync(configPath, JSON.stringify(config));
  pnpm(
    [
      "dlx",
      "@tauri-apps/cli@2.13.0",
      "build",
      "--ci",
      "--bundles",
      windows ? "nsis" : "app",
      "--config",
      configPath,
      ...process.argv.slice(2),
    ],
    app,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
