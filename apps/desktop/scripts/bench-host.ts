import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GoPurpose, planGo, runGo } from "./lib/go.js";
import { resolveDesktopTarget } from "./lib/target.js";

export async function runBenchHost() {
  // Overlay the host entry point so each iteration forces a real recompile and
  // relink without touching the checkout. Reuse the already built frontend.
  await access("embed/app/index.html");
  const target = resolveDesktopTarget();
  const file = resolve("main.go");
  const source = await readFile(file, "utf8");
  const temp = await mkdtemp(resolve(".cache/bench-"));
  try {
    const changed = join(temp, "entry.go");
    const overlay = join(temp, "overlay.json");
    await writeFile(overlay, JSON.stringify({ Replace: { [file]: changed } }));
    const timings = [];
    const title = /^const\s+appName\s*=\s*"Kipivo"/m;
    if (!title.test(source)) throw new Error("The desktop title definition has changed");
    const buildPlan = planGo({
      target,
      purpose: GoPurpose.DEV,
      args: ["build", "-overlay", overlay, "-o", join(temp, "desktop"), "."],
    });
    for (let run = 0; run <= 9; run++) {
      await writeFile(changed, source.replace(title, `$& + " ${Date.now()}"`));
      const t = performance.now();
      runGo(buildPlan);
      if (run) timings.push(Math.round(performance.now() - t));
    }
    timings.sort((a, b) => a - b);
    console.log("Desktop host edit and link, 9 warm runs (ms):", timings.join(", "));
    console.log("Median (ms):", timings[4]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await runBenchHost();
}
