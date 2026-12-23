import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import isolatedAuth from "../../../scripts/workspace/isolated-auth.json" with { type: "json" };
import config from "../src-tauri/tauri.conf.json" with { type: "json" };

const defaultTarget = fileURLToPath(new URL("../../../target", import.meta.url));

export const runtimeEntries = [
  { root: fileURLToPath(new URL("../../../packages/agent", import.meta.url)), name: "agent" },
  { root: fileURLToPath(new URL("../../../packages/daemon", import.meta.url)), name: "service" },
];

export function configureRust(env, task) {
  const wrapper = env.RUSTC_WRAPPER ?? env.CARGO_BUILD_RUSTC_WRAPPER;
  if (!wrapper || !/(?:^|[\\/])sccache(?:\.exe)?$/i.test(wrapper)) return;
  // Let Cargo reuse the workspace crates locally. sccache still handles dependencies.
  env.CARGO_INCREMENTAL ??= task === "dev" ? "1" : "0";
  if (env.CARGO_INCREMENTAL === "1") env.SCCACHE_ALLOW_INCREMENTAL ??= "1";
  env.SCCACHE_BASEDIRS ??= fileURLToPath(new URL("../../../", import.meta.url));
}

export function desktopWebEnv(env) {
  // Keep the disposable site independent of the developer's database, OAuth apps and mailer.
  return {
    ...env,
    ...isolatedAuth,
    WEB_PORT: "3100",
    API_PORT: "3101",
    API_UPSTREAM_URL: "http://127.0.0.1:3101",
    BETTER_AUTH_URL: "http://127.0.0.1:3100",
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
  };
}

const productName = `${config.productName} Dev`;
// A Tauri config patch replaces the whole windows array. Keep the shared window settings.
const development = {
  productName,
  identifier: `${config.identifier}.dev`,
  mainBinaryName: "kipivo-desktop-dev",
  app: {
    windows: config.app.windows.map((window) =>
      window.label === "main" ? { ...window, title: productName } : window,
    ),
  },
};

export function desktopCommand(task, args, cargoTargetDir = defaultTarget) {
  const flags = [...args];
  let environment = task === "dev" ? "dev" : "prod";
  if (task === "build" && flags.length && !flags[0].startsWith("-")) {
    environment = flags.shift();
  }
  if (environment === "prod") return { args: [task, ...flags], node: "kipivo-node" };
  if (environment !== "dev") {
    throw new Error(`Unknown desktop environment "${environment}". Use dev or prod.`);
  }
  if (task === "build" && cargoTargetDir === "") {
    throw new Error("CARGO_TARGET_DIR cannot be empty.");
  }
  // Tauri clears the bundle directory on each build. Leave relative paths relative
  // so Cargo resolves them from src-tauri just as it does for a production build.
  return {
    args: [task, "--config", JSON.stringify(development), ...flags],
    node: task === "build" ? "kipivo-dev-node" : undefined,
    targetDir: task === "build" ? join(cargoTargetDir, "dev") : undefined,
  };
}

// CI builds native release targets. On macOS test the re-signed executable inside the app.
export function packagedExecutables(
  environment,
  cargoTargetDir = defaultTarget,
  platform = process.platform,
) {
  const { node, targetDir } = desktopCommand("build", [environment], cargoTargetDir);
  const release = resolve(
    fileURLToPath(new URL("../src-tauri/", import.meta.url)),
    targetDir ?? cargoTargetDir,
    "release",
  );
  const product = environment === "dev" ? development : config;
  const directory =
    platform === "darwin"
      ? join(release, "bundle", "macos", product.productName + ".app", "Contents", "MacOS")
      : release;
  const suffix = platform === "win32" ? ".exe" : "";
  const prefix = environment === "dev" ? "kipivo-dev-" : "kipivo-";
  return {
    node: join(directory, node + suffix),
    rg: join(directory, prefix + "rg" + suffix),
    browser: join(directory, prefix + "agent-browser" + suffix),
    desktop: join(directory, (product.mainBinaryName ?? "kipivo-desktop") + suffix),
  };
}
