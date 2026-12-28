import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

export function runTurbo(args: string[] = []) {
  const { env, platform, arch } = process;
  const home = homedir();
  const base =
    env.XDG_CACHE_HOME ??
    (platform === "darwin"
      ? path.join(home, "Library", "Caches")
      : platform === "win32"
        ? (env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"))
        : path.join(home, ".cache"));

  // Only share deterministic workspace tasks. Keep native targets local to each checkout.
  env.TURBO_CACHE_DIR ??= env.CI ? ".turbo/cache" : path.join(base, "kipivo", "turbo");
  const bun = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim();
  env.KIPIVO_BUILD_PLATFORM = `${platform}-${arch}-${process.version}-bun${bun}`;

  const turbo = createRequire(import.meta.url).resolve("turbo");
  const result = spawnSync(process.execPath, [turbo, "run", ...args], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (import.meta.main) {
  runTurbo(process.argv.slice(2));
}
