import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

const cwd = resolve(import.meta.dirname, "../..");
const rustTasks = new Set(["all", "fmt", "test"]);

export function parseRustCheckArgs(args: { task?: string } | undefined, rawArgs: string[] = []) {
  if (rawArgs[0] && rustTasks.has(rawArgs[0])) {
    return { task: rawArgs[0], extra: rawArgs.slice(1) };
  }
  const task = String(args?.task || "all");
  return { task, extra: rawArgs };
}

// Prefer the same rustup installation for builds, metadata and checks. Keep
// the system PATH as a fallback when Cargo is installed without rustup.
export function runCargo(
  args: readonly string[],
  {
    cwd,
    capture = false,
    env = process.env,
  }: { cwd?: string; capture?: boolean; env?: NodeJS.ProcessEnv } = {},
) {
  const home = env.CARGO_HOME || join(homedir(), ".cargo");
  const path = [join(home, "bin"), env.PATH].filter(Boolean).join(delimiter);
  return execFileSync("cargo", args, {
    cwd,
    env: { ...env, PATH: path },
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    maxBuffer: 16 << 20,
  });
}

export function cargoExecutable(messages: string, binary: string) {
  const matches: string[] = [];
  for (const line of messages.split("\n")) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (
      event.reason === "compiler-artifact" &&
      event.target?.name === binary &&
      event.target.kind?.includes("bin") &&
      !event.profile?.test &&
      typeof event.executable === "string"
    ) {
      matches.push(event.executable);
    }
  }
  if (matches.length !== 1 || !matches[0] || !isAbsolute(matches[0])) {
    throw new Error(`Cargo must report exactly one absolute ${binary} executable path`);
  }
  return matches[0];
}

// The Cargo message is authoritative for target-dir overrides, custom
// profiles and cached builds. Never infer a path from a previous build.
export function buildRustBinary(
  binary: "kipivo-core" | "kipivo-cli",
  options: { cwd?: string; manifest?: string; target?: string; release?: boolean },
) {
  const messages = runCargo(
    [
      "build",
      "--locked",
      "-p",
      binary,
      "--bin",
      binary,
      ...(options.manifest ? ["--manifest-path", options.manifest] : []),
      ...(options.release ? ["--release"] : []),
      ...(options.target ? ["--target", options.target] : []),
      "--message-format=json-render-diagnostics",
    ],
    { cwd: options.cwd, capture: true },
  );
  return cargoExecutable(messages, binary);
}

export function runRustCheck(task = "all", args: string[] = []) {
  if (!rustTasks.has(task)) throw new Error("Unknown Rust check: " + task);

  if (task !== "test") runCargo(["fmt", "--all", "--check"], { cwd });
  if (task === "all") {
    // A workspace build unifies features. Check these libraries without
    // kipivo-core so a dependency on the sandbox executor fails to compile.
    runCargo(["check", "--locked", "--all-targets", "-p", "kipivo-git", "-p", "kipivo-analysis"], {
      cwd,
    });
    runCargo(["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"], {
      cwd,
    });
  }
  if (task !== "fmt") runCargo(["test", "--workspace", "--locked", ...args], { cwd });
}

if (import.meta.main) {
  const [task = "all", ...args] = process.argv.slice(2);
  runRustCheck(task, args);
}
