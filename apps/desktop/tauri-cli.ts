import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { run } from "@tauri-apps/cli";
import { buildTauriCliArgs, resolveTauriIconPlan } from "./desktop-icon";
import config from "./src-tauri/tauri.conf.json";

const rawArgs = process.argv.slice(2);
const options = {
  version: config.version,
  bundleIcons: config.bundle.icon,
  overrideChannel: process.env.KIPIVO_DESKTOP_ICON_CHANNEL,
};

function needsRegeneration(sourcePath: string, generatedPaths: readonly string[]): boolean {
  const sourceMtime = statSync(sourcePath).mtimeMs;
  for (const filePath of generatedPaths) {
    try {
      if (statSync(filePath).mtimeMs < sourceMtime) return true;
    } catch {
      return true;
    }
  }
  return false;
}

const plan = resolveTauriIconPlan(rawArgs, options);
if (plan?.generatedIconsDir) {
  const tauriDir = join(import.meta.dir, "src-tauri");
  const sourcePath = join(tauriDir, plan.sourceIcon);
  const outputDir = join(tauriDir, plan.generatedIconsDir);
  const generatedPaths = plan.bundleIcons.map((icon) => join(tauriDir, icon));
  if (needsRegeneration(sourcePath, generatedPaths)) {
    mkdirSync(outputDir, { recursive: true });
    await run(["icon", sourcePath, "--output", outputDir], "bun run tauri");
  }
}

const args = buildTauriCliArgs(rawArgs, options);

try {
  await run(args, "bun run tauri");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
