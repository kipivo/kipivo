import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { GoPurpose, planBindings, planGo, readGoRoot, runGo } from "./lib/go.js";
import { resolveDesktopTarget } from "./lib/target.js";

export async function runCheckHost(files: string[] = []) {
  const target = resolveDesktopTarget();
  const gofmt = join(readGoRoot({ target }), "bin", "gofmt");
  const goFiles = files.length > 0 ? files : globSync("*.go").sort();
  const formatting = execFileSync(
    gofmt,
    ["-l", "../../internal", "../../locales", "cmd", "scripts/winicon", ...goFiles],
    {
      encoding: "utf8",
    },
  );
  if (formatting.trim()) throw new Error("Run gofmt on\n" + formatting);

  await mkdir(".cache", { recursive: true });
  const temp = await mkdtemp(".cache/check-");
  try {
    const path = join(temp, "bindings.gen.ts");
    runGo(planBindings({ target, output: path }));
    if (!(await readFile(path)).equals(await readFile("src/bindings.gen.ts"))) {
      throw new Error("Run bun run cli desktop generate to update the WebView bindings");
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }

  const packages = ["kipivo/apps/desktop/...", "kipivo/internal/...", "kipivo/locales"];
  runGo(planGo({ target, purpose: GoPurpose.CHECK, args: ["vet", "-tags=e2e", ...packages] }));
  runGo(
    planGo({
      target,
      purpose: GoPurpose.CHECK,
      args: ["test", "-race", "-timeout=90s", "-count=1", ...packages],
    }),
  );
}

if (import.meta.main) {
  await runCheckHost(process.argv.slice(2));
}
