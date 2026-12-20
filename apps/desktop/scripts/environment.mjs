import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../src-tauri/tauri.conf.json" with { type: "json" };

const defaultTarget = fileURLToPath(new URL("../../../target", import.meta.url));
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
  if (environment === "prod") return { args: [task, ...flags] };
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
    targetDir: task === "build" ? join(cargoTargetDir, "dev") : undefined,
  };
}
