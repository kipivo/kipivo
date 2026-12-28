import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type ExtractedApp, extractAndVerifyBundle } from "./lib/bundle-verify.js";
import { testDesktop } from "./lib/desktop-tests.js";
import { GoPurpose, planGo, runGo } from "./lib/go.js";
import { APP_EXECUTABLE_NAME } from "./lib/release.js";
import { resolveDesktopTarget } from "./lib/target.js";

// Check only this process's window geometry. No screen capture or Apple Events.
function visible(pid: number) {
  const check = `ObjC.import("CoreGraphics");
  const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0));
  ObjC.deepUnwrap(list).some(w => w.kCGWindowOwnerPID === %PID% &&
    w.kCGWindowLayer === 0 && w.kCGWindowBounds.Width >= 660 && w.kCGWindowBounds.Height >= 520)`;
  return (
    execFileSync(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", check.replace("%PID%", String(pid))],
      { encoding: "utf8", timeout: 5000 },
    ).trim() === "true"
  );
}

async function launch({ appDir, home }: ExtractedApp) {
  const bin = join(appDir, "Contents", "MacOS", APP_EXECUTABLE_NAME);
  const proc = spawn(bin, [], {
    cwd: home,
    stdio: "ignore",
    env: {
      HOME: home,
      CFFIXED_USER_HOME: home,
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
    },
  });
  const exit = once(proc, "exit");
  try {
    // The profile is created only when React successfully calls Desktop.open().
    const profile = join(home, ".kipivo", "desktop");
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
      await delay(150);
      if (proc.pid !== undefined && existsSync(profile) && visible(proc.pid)) {
        if (((await stat(profile)).mode & 0o077) !== 0) throw new Error("Invalid profile mode");
        console.log("Verified packaged WebView startup in an empty home with system PATH");
        return;
      }
    }
    throw new Error("The packaged window did not initialize");
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
    const timer = setTimeout(() => proc.kill("SIGKILL"), 3000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function runDesktopSmoke() {
  const target = resolveDesktopTarget();
  await extractAndVerifyBundle({
    target,
    exercise: async ({ appDir, home }) => {
      await launch({ appDir, home });
      // These suites use a freshly compiled test host with packaged helpers.
      const extraEnv = { TEST_BUNDLE: appDir };
      runGo(
        planGo({
          target,
          purpose: GoPurpose.TEST,
          args: ["test", "-count=1", "-timeout=90s", "."],
          extraEnv,
        }),
      );
      testDesktop({ target, extraEnv });
    },
  });
}

if (import.meta.main) {
  await runDesktopSmoke();
}
