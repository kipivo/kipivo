import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildRustBinary } from "../../../scripts/workspace/rust.js";
import { verifyHelper } from "./lib/artifacts.js";
import { bundleLayout } from "./lib/release.js";
import { type DesktopTarget, resolveDesktopTarget } from "./lib/target.js";

export async function buildCore(runtime: string, target: DesktopTarget) {
  const executable = buildRustBinary("kipivo-core", {
    manifest: "../../Cargo.toml",
    target: target.rustTriple,
    release: true,
  });
  await mkdir(runtime, { recursive: true });
  const stage = await mkdtemp(join(runtime, ".core-"));
  try {
    const name = bundleLayout(target).helper("kipivo-core");
    const helper = join(stage, name);
    await copyFile(executable, helper);
    await chmod(helper, 0o755);
    await verifyHelper(helper, target);
    await rename(helper, join(runtime, name));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) await buildCore(".cache/runtime", resolveDesktopTarget());
