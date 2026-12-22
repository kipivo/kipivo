import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkNativeArchitecture } from "../../../scripts/architecture-checks/native.mjs";
import { desktopCommand, packagedExecutables } from "./environment.mjs";
import { buildTarget, verifyBundledNode, withBundledNode } from "./node-runtime.mjs";
import { withDesktopTools } from "./tool-runtime.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const [task, ...args] = process.argv.slice(2);
const env = process.env;
delete env.KIPIVO_BUNDLED_NODE;
delete env.KIPIVO_NODE_LICENSE;
delete env.KIPIVO_TOOL_NOTICES;
delete env.KIPIVO_RG_BIN;
delete env.KIPIVO_BROWSER_BIN;
if (task === "dev" || task === "check" || task === "tools")
  env.KIPIVO_NODE_BIN ??= process.execPath;

if (
  env.RUSTC_WRAPPER === undefined &&
  env.CARGO_BUILD_RUSTC_WRAPPER === undefined &&
  spawnSync("sccache", ["--version"], { stdio: "ignore" }).status === 0
) {
  env.RUSTC_WRAPPER = "sccache";
}
const wrapper = env.RUSTC_WRAPPER ?? env.CARGO_BUILD_RUSTC_WRAPPER;
if (wrapper && /(?:^|[\\/])sccache(?:\.exe)?$/i.test(wrapper)) {
  env.CARGO_INCREMENTAL ??= "0";
  env.SCCACHE_BASEDIRS ??= fileURLToPath(new URL("../../../", import.meta.url));
}

if (task === "dev" || task === "build" || task === "check" || task === "tools") {
  const { build } = await import("vite");
  // Vite's production build sets NODE_ENV globally. Restore it before the UI dev server starts.
  const previous = env.NODE_ENV;
  for (const [pkg, name] of [
    ["agent", "agent"],
    ["daemon", "service"],
  ]) {
    const root = new URL("../../../packages/" + pkg + "/", import.meta.url);
    await build({ root: fileURLToPath(root) });
    env["KIPIVO_" + name.toUpperCase() + "_BUNDLE"] = fileURLToPath(
      new URL("dist/" + name + ".mjs", root),
    );
  }
  if (previous === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = previous;
}

function cargo(...options) {
  const result = spawnSync("cargo", options, { cwd: desktop, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (task === "check") {
  const metadata = execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--no-deps", "--locked", "--offline"],
    { cwd: desktop, encoding: "utf8" },
  );
  const errors = checkNativeArchitecture(JSON.parse(metadata));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  cargo("fmt", "--all", "--check");
  cargo("clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings");
  cargo("test", "--workspace", "--locked");
} else if (task === "verify") {
  const executables = packagedExecutables(args[0] ?? "prod", env.CARGO_TARGET_DIR);
  await verifyBundledNode(
    executables,
    new URL("../../../packages/agent/dist/agent.mjs", import.meta.url),
  );
} else if (task === "generate") {
  cargo(
    "test",
    "--locked",
    "-p",
    "kipivo-desktop",
    "ipc::generate_typescript_bindings",
    "--",
    "--ignored",
    "--exact",
  );
} else if (task === "agent") {
  cargo("test", "--locked", "-p", "kipivo-agent", "live_conversation", "--", "--ignored");
} else if (task === "tools") {
  await withDesktopTools({ target: buildTarget([]), dev: true }, async (tools) => {
    execFileSync(
      "cargo",
      [
        "test",
        "--locked",
        "-p",
        "kipivo-agent",
        "process::tests::desktop_tools",
        "--",
        "--exact",
        "--ignored",
      ],
      {
        cwd: desktop,
        env: { ...env, KIPIVO_RG_BIN: tools.rg, KIPIVO_BROWSER_BIN: tools.browser },
        stdio: "inherit",
      },
    );
  });
} else if (task === "dev" || task === "build") {
  const command = desktopCommand(task, args, env.CARGO_TARGET_DIR);
  if (command.targetDir) env.CARGO_TARGET_DIR = command.targetDir;
  process.chdir(desktop);
  const { run } = await import("@tauri-apps/cli");
  const start = () => run(command.args, "tauri");
  if (args.includes("--help") || args.includes("-h")) await start();
  else {
    const target = buildTarget(args);
    const dev = task === "dev" || command.node === "kipivo-dev-node";
    await withDesktopTools({ target, dev }, async (tools) => {
      if (!command.node) {
        env.KIPIVO_RG_BIN = tools.rg;
        env.KIPIVO_BROWSER_BIN = tools.browser;
        return;
      }
      await withBundledNode({ name: command.node, target }, async ({ bundle, license }) => {
        env.KIPIVO_BUNDLED_NODE = command.node;
        env.KIPIVO_NODE_LICENSE = license;
        env.KIPIVO_TOOL_NOTICES = tools.notices;
        bundle.externalBin.push(...tools.externalBin);
        command.args.splice(1, 0, "--config", JSON.stringify({ bundle }));
        await start();
      });
    });
    // The live dev server only needs the staged binaries. Clean up staging first.
    if (!command.node) await start();
  }
} else {
  throw new Error("Expected dev, build, verify, check, generate, agent, or tools");
}
