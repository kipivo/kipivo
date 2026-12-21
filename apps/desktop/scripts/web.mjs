import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import vite from "vite/package.json" with { type: "json" };
import { desktopWebEnv } from "./environment.mjs";

// Each app loads its own Vite config in a separate process using the workspace's pinned CLI.
const cli = fileURLToPath(new URL(vite.bin.vite, import.meta.resolve("vite/package.json")));
const env = desktopWebEnv(process.env);
const servers = new Set();

function stop() {
  for (const server of servers) server.kill();
  servers.clear();
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
console.log(
  "Desktop web development at http://127.0.0.1:1420 (in-memory database, simulated chat)",
);
for (const app of ["desktop", "web", "api"]) {
  const args = [cli, "--clearScreen", "false"];
  if (app === "desktop") args.push("--mode", "desktop-web");
  const server = spawn(process.execPath, args, {
    cwd: new URL(`../../${app}/`, import.meta.url),
    stdio: [app === "desktop" ? "inherit" : "ignore", "inherit", "inherit"],
    env,
  });
  servers.add(server);
  server.once("error", (error) => {
    console.error(`Unable to start ${app}: ${error.message}`);
    process.exitCode = 1;
    stop();
  });
  server.once("exit", (code, signal) => {
    if (!servers.delete(server)) return;
    process.exitCode = code ?? (signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1);
    stop();
  });
}
