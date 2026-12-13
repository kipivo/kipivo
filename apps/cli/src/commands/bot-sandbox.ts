import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runnerBinaryFromEnv } from "../env.js";

function binary() {
  const executable = process.platform === "win32" ? "kipivod.exe" : "kipivod";
  return (
    runnerBinaryFromEnv() ||
    ["../", "../../../../target/debug/"]
      .map((dir) => fileURLToPath(new URL(dir + executable, import.meta.url)))
      .find((path) => existsSync(path)) ||
    executable
  );
}

export async function runBotSandbox(args: readonly string[], print: (value: unknown) => void) {
  const params: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") continue;
    if (arg === "--state-dir") {
      if (!args[++i] || args[i]?.startsWith("--")) throw new Error("Missing --state-dir value");
      continue;
    }
    params.push(arg);
  }
  const [action, env, path, paths] = params;
  const valid =
    action === "preview"
      ? env === "--root" &&
        path &&
        !path.startsWith("--") &&
        (params.length === 3 || (params.length === 4 && paths === "--paths"))
      : action === "prepare"
        ? (env === "remote" || env === "container") && path === "--confirm" && params.length === 3
        : (action === "check" || action === "probe") &&
          (env === "remote" || env === "local" || env === "container") &&
          params.length === 2;
  if (!valid)
    throw new Error(
      "Usage: kipivo bot sandbox check|probe <local|container|remote>, prepare <container|remote> --confirm, or preview --root <directory> [--paths]",
    );
  const { stdout } = await promisify(execFile)(binary(), ["sandbox", ...params], {
    maxBuffer: 32 * 1024 * 1024,
    timeout: 405000,
  }).catch((error: { stderr?: string }) => {
    throw new Error(
      error.stderr?.trim().slice(0, 350) ||
        "Cannot run kipivod sandbox. Check KIPIVO_RUNNER_BIN and the Runner version.",
    );
  });
  print(JSON.parse(stdout));
}
