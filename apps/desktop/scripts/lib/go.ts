import { type ChildProcess, type StdioOptions, spawn, spawnSync } from "node:child_process";
import { assertGoCommand, buildToolchainEnv, GoPurpose } from "./environment.js";
import type { GoBuildInfo } from "./go-build-info.js";
import { releaseOrigin } from "./release-site.js";
import { appVersion } from "./release.js";
import { type DesktopTarget, resolveDesktopTarget } from "./target.js";

export { GoPurpose } from "./environment.js";

const versionFlag = "-X main.appVersion=" + appVersion;
const RELEASE_LDFLAGS = "-s -w -X github.com/egoist/mygo.production=1 " + versionFlag;

export interface GoEnvironment {
  target?: DesktopTarget;
  baseEnv?: NodeJS.ProcessEnv;
}
interface GoRequest extends GoEnvironment {
  purpose: GoPurpose;
  args: readonly string[];
  webOrigin?: string;
  extraEnv?: NodeJS.ProcessEnv;
}
type GoPlan = ReturnType<typeof planGo>;
type BuildRequest = { target?: DesktopTarget; output: string };

export function planGo({
  target = resolveDesktopTarget(),
  purpose,
  args,
  webOrigin,
  extraEnv = {},
  baseEnv = process.env,
}: GoRequest) {
  if (!Array.isArray(args) || args.length === 0 || typeof args[0] !== "string") {
    throw new Error("Go arguments must begin with a subcommand");
  }
  const command = args[0];
  const rest = args.slice(1);
  assertGoCommand(purpose, command);
  if (
    purpose !== GoPurpose.RELEASE &&
    rest.some((arg) => /^--?(?:trimpath|buildvcs)(?:=|$)/.test(arg))
  ) {
    throw new Error("Go task cannot override shared build flags");
  }
  if (purpose === GoPurpose.GENERATE && !extraEnv.MYGO_GENERATE) {
    throw new Error("Binding generation requires a non-empty extraEnv.MYGO_GENERATE path");
  }
  // The bundle task selects the output path. Only this planner selects the
  // release entry point and flags, including flags omitted from Go build info.
  if (purpose === GoPurpose.RELEASE) {
    if (
      rest.length !== 3 ||
      rest[0] !== "-o" ||
      typeof rest[1] !== "string" ||
      !rest[1] ||
      rest[2] !== "."
    ) {
      throw new Error("Release builds require exactly go build -o <output> .");
    }
    const site = releaseOrigin(webOrigin);
    rest.unshift(
      "-ldflags",
      RELEASE_LDFLAGS +
        (target.platform === "win32" ? " -H=windowsgui" : "") +
        " -X kipivo/internal/host.packagedSite=" +
        site,
    );
  }

  if (purpose === GoPurpose.DEV) {
    // Go uses the last -ldflags value. Preserve the live WebView's port.
    const flags = rest.indexOf("-ldflags");
    if (flags === -1) rest.unshift("-ldflags", versionFlag);
    else rest[flags + 1] += " " + versionFlag;
  }

  const env = buildToolchainEnv(target, { purpose, extra: extraEnv, base: baseEnv });
  const plannedArgs =
    purpose === GoPurpose.INSPECT
      ? [command, ...rest]
      : [
          command,
          // MyGo reads Go source files during binding generation to preserve parameter names and JSDoc.
          purpose === GoPurpose.GENERATE ? "-trimpath=false" : "-trimpath",
          "-buildvcs=false",
          ...rest,
        ];

  return Object.freeze({
    file: "go",
    args: Object.freeze(plannedArgs),
    env,
    purpose,
  });
}

export function planBindings({ target, output }: BuildRequest) {
  return planGo({
    target,
    purpose: GoPurpose.GENERATE,
    args: ["run", "."],
    extraEnv: { MYGO_GENERATE: output },
  });
}

// The resource tool runs on the build host. Only the resulting object targets Windows.
export function planWindowsIcon(action: "build" | "verify", file: string, env: GoEnvironment = {}) {
  return planGo({
    ...env,
    purpose: GoPurpose.ICON,
    args: ["run", "./scripts/winicon", action, "../../internal/nativeui/icons/app.png", file],
  });
}

export function planRelease({ target, output, webOrigin }: BuildRequest & { webOrigin?: string }) {
  return planGo({
    target,
    purpose: GoPurpose.RELEASE,
    webOrigin,
    args: ["build", "-o", output, "."],
  });
}

type RunOptions = { cwd?: string; capture?: boolean; failureDetail?(stdout: string): string };
export function runGo(plan: GoPlan, options: RunOptions & { capture: true }): string;
export function runGo(plan: GoPlan, options?: RunOptions): string | undefined;
export function runGo(plan: GoPlan, { cwd, capture = false, failureDetail }: RunOptions = {}) {
  const result = spawnSync(plan.file, plan.args, {
    cwd,
    env: plan.env,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    let detail = capture && result.stderr?.trim() ? `: ${result.stderr.trim()}` : "";
    if (capture && failureDetail) detail += failureDetail(result.stdout);
    throw new Error(`go ${plan.args[0]} failed (${result.signal ?? result.status})${detail}`);
  }
  return capture ? result.stdout : undefined;
}

export function spawnGo(
  plan: GoPlan,
  { cwd, stdio = "inherit" }: { cwd?: string; stdio?: StdioOptions } = {},
) {
  return spawn(plan.file, plan.args, {
    cwd,
    stdio,
    env: plan.env,
  });
}

export function waitForGoProcess(proc: ChildProcess) {
  return new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    proc.once("error", reject);
    proc.once("exit", (code, signal) => resolve([code, signal]));
  });
}

export function readGoBuildInfo(
  binary: string,
  { target = resolveDesktopTarget(), baseEnv = process.env }: GoEnvironment = {},
): GoBuildInfo {
  const plan = planGo({
    target,
    purpose: GoPurpose.INSPECT,
    args: ["version", "-m", "-json", binary],
    baseEnv,
  });
  return JSON.parse(runGo(plan, { capture: true }));
}

export function readGoRoot({
  target = resolveDesktopTarget(),
  baseEnv = process.env,
}: GoEnvironment = {}) {
  const plan = planGo({
    target,
    purpose: GoPurpose.INSPECT,
    args: ["env", "GOROOT"],
    baseEnv,
  });
  return runGo(plan, { capture: true }).trim();
}
