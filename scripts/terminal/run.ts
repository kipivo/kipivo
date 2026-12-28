import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { publishOutputs } from "../workspace/publish.js";
import { buildRustBinary } from "../workspace/rust.js";
import {
  archiveTerminal,
  buildTerminal,
  cli,
  root,
  terminalTarget,
  testTerminal,
} from "./build.js";
import { parseTurns, soakTerminal } from "./soak.js";

export function developmentEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const profile = env.KIPIVO_DATA_DIR?.trim()
    ? env.KIPIVO_DATA_DIR
    : join(home, ".kipivo", "cli-dev");
  return { ...env, KIPIVO_DATA_DIR: profile };
}

export async function runTerminal(task: string | undefined, args: string[], turns?: string) {
  if (!task || !["dev", "test", "build"].includes(task) || (task !== "dev" && args.length))
    throw new Error("Expected dev [arguments], test or build");
  const count = parseTurns(turns);
  const target = terminalTarget();
  if (task === "dev") {
    const env = developmentEnv(process.env, homedir());
    const exe = buildRustBinary("kipivo-cli", { cwd: root });
    const child = spawnSync(exe, args, { env, stdio: "inherit" });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
    return;
  }
  const destination = join(cli, task === "build" ? "dist" : ".cache/test");
  await mkdir(destination, { recursive: true });
  const stage = await mkdtemp(join(destination, ".terminal-"));
  try {
    const exe = await buildTerminal(join(stage, target.name), target);
    if (task === "test") {
      await testTerminal(exe);
      if (count) await soakTerminal(exe, count);
      return;
    }
    const names = await archiveTerminal(stage, target);
    await publishOutputs({ stage, destination, names });
    console.log("Verified " + join(destination, target.archive));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) await runTerminal(process.argv[2], process.argv.slice(3));
