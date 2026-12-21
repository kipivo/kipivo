import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkNativeArchitecture } from "../../../scripts/architecture-checks/native.mjs";
import { desktopCommand } from "./environment.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const [task, ...args] = process.argv.slice(2);
const env = process.env;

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
} else if (task === "dev" || task === "build") {
  const command = desktopCommand(task, args, env.CARGO_TARGET_DIR);
  if (command.targetDir) env.CARGO_TARGET_DIR = command.targetDir;
  process.chdir(desktop);
  const { run } = await import("@tauri-apps/cli");
  await run(command.args, "tauri");
} else {
  throw new Error("Expected dev, build, check, generate, or agent");
}
