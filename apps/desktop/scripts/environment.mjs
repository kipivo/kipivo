import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../src-tauri/tauri.conf.json" with { type: "json" };

const defaultTarget = fileURLToPath(new URL("../../../target", import.meta.url));

export function desktopWebEnv(env) {
  // Keep the disposable site independent of the developer's database, OAuth apps and mailer.
  return {
    ...env,
    WEB_PORT: "3100",
    API_PORT: "3101",
    WEB_TRUSTED_PROXY_IPS: "none",
    API_TRUSTED_PROXY_IPS: "127.0.0.1,::1",
    API_UPSTREAM_URL: "http://127.0.0.1:3101",
    BETTER_AUTH_URL: "http://127.0.0.1:3100",
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
    DATABASE_URL: "",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    RESEND_API_KEY: "",
    AUTH_EMAIL_FROM: "",
    AUTH_EMAIL_WEBHOOK_URL: "",
    AUTH_EMAIL_WEBHOOK_SECRET: "",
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
