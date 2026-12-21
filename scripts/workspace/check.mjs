import { spawnSync } from "node:child_process";

function run(command, ...args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function pnpm(...args) {
  const cli = process.env.npm_execpath;
  if (cli && /\.[cm]?js$/.test(cli)) run(process.execPath, cli, ...args);
  else run(cli ?? "pnpm", ...args);
}

for (const script of [
  "lint",
  "format:check",
  "check:arch",
  "check:skills",
  "db:check",
  "typecheck",
  "typecheck:tests",
  "test",
  "build",
])
  pnpm("run", script);
if (process.argv[2] === "all") pnpm("run", "check:desktop");
