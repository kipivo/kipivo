import { GoPurpose, planBindings, planGo, runGo } from "./go.js";
import { assertHostArtifacts } from "./preflight.js";
import { developmentEnv } from "./release-site.js";
import { resolveDesktopTarget } from "./target.js";

export async function runDevHost(target = resolveDesktopTarget()) {
  await assertHostArtifacts();
  runGo(planGo({ target, purpose: GoPurpose.DEV, baseEnv: developmentEnv(), args: ["run", "."] }));
}

export function runGenerateBindings(output = "src/bindings.gen.ts") {
  runGo(planBindings({ output }));
}

export function runDesktopIntegrations(target = resolveDesktopTarget()) {
  runGo(
    planGo({
      target,
      purpose: GoPurpose.TEST,
      args: [
        "test",
        "-count=1",
        "-timeout=120s",
        "-v",
        "-run",
        "^Test(BunPi|InstalledPi|InstalledCodex|ReferenceAccount)$",
        ".",
      ],
      extraEnv: { TEST_REFERENCE: "../.." },
    }),
  );
}
