import { spawn } from "node:child_process";
import { once } from "node:events";

export type Command = [program: string, ...args: string[]];
type CheckRunner = (args: Command) => Promise<number>;
const independent: Command[] = [
  ["bun", "run", "lint"],
  ["bun", "x", "--no-install", "oxfmt", "--check", "."],
  ["bun", "run", "cli", "check", "arch"],
  ["bun", "run", "cli", "check", "skills"],
  ["bun", "run", "cli", "check", "docs"],
  ["bun", "run", "db:check"],
];

const ordered: Command[] = [
  ["bun", "run", "typecheck"],
  ["bun", "run", "test"],
  ["bun", "run", "build"],
];
const desktop: Command = ["bun", "run", "--filter", "desktop", "check:desktop"];

export async function runCheck([command, ...args]: Command): Promise<number> {
  try {
    const child = spawn(command, args, { stdio: "inherit" });
    const [code, signal] = await once(child, "close");
    if (code !== 0) console.error("Check failed:", command, ...args, signal ?? code);
    return code ?? 1;
  } catch (error) {
    console.error(
      "Cannot start check:",
      command,
      ...args,
      error instanceof Error ? error.message : String(error),
    );
    return 1;
  }
}

export function runDesktopChecks() {
  return runCheck(desktop);
}

export async function runWorkspaceChecks({
  all = false,
  run = runCheck,
}: { all?: boolean; run?: CheckRunner } = {}) {
  // Wait for every reader. Report the first failure in the original command order.
  const codes = await Promise.all(independent.map((task) => run(task)));
  const failure = codes.find((code) => code !== 0);
  if (failure !== undefined) return failure;

  for (const task of ordered) {
    const code = await run(task);
    if (code !== 0) return code;
  }
  return all ? run(desktop) : 0;
}

if (import.meta.main) {
  process.exitCode = await runWorkspaceChecks({ all: process.argv[2] === "all" });
}
