import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { publishOutputs } from "../../../scripts/workspace/publish.js";
import { buildCore } from "./core.js";
import { type DesktopTarget, resolveDesktopTarget } from "./lib/target.js";

// Assemble the verified Rust helper outside the live runtime directory.
export async function prepareRuntime(runtime: string, target: DesktopTarget) {
  await mkdir(runtime, { recursive: true });
  await buildCore(runtime, target);
}

export async function runPrepareRuntime(target = resolveDesktopTarget()) {
  const destination = ".cache";
  await mkdir(destination, { recursive: true });
  const stage = await mkdtemp(join(destination, ".prepare-"));
  try {
    await prepareRuntime(join(stage, "runtime"), target);
    await publishOutputs({ stage, destination, names: ["runtime"] });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await runPrepareRuntime();
}
