import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../../apps/desktop/", import.meta.url));
const require = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));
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
  env.SCCACHE_BASEDIRS ??= fileURLToPath(new URL("../../", import.meta.url));
}

function cargo(...options) {
  const result = spawnSync("cargo", options, { cwd: desktop, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (task === "check") {
  cargo("fmt", "--all", "--check");
  cargo("clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings");
  cargo("test", "--workspace", "--locked");
} else if (task === "agent") {
  cargo("test", "--locked", "-p", "kipivo-agent", "live_conversation", "--", "--ignored");
} else if (task === "dev" || task === "build") {
  process.chdir(desktop);
  await require("@tauri-apps/cli").run([task, ...args], "tauri");
} else {
  throw new Error("Expected dev, build, check, or agent");
}
