import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export function runBrowser(command: string | undefined, args: string[] = []) {
  const installing = command === "install";
  if (!installing && command !== "test") throw new Error("Expected install or test");

  const local = fileURLToPath(new URL("../../.cache/playwright", import.meta.url));
  // Never prune another workspace's browsers when installing a test runtime.
  if (installing || existsSync(local)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= local;
  process.env.PLAYWRIGHT_SKIP_BROWSER_GC = "1";
  const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
  const options = installing ? ["chromium", "--only-shell"] : [];
  const result = spawnSync(process.execPath, [cli, command, ...options, ...args], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  runBrowser(command, args);
}
