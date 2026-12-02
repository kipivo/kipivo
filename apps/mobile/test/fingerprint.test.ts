import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

test("Info.plist changes invalidate the iOS runtime and preserve the Android runtime", () => {
  const dir = mkdtempSync(join(tmpdir(), "kipivo-fingerprint-"));
  const cli = require.resolve("expo-updates/bin/cli");
  const config = {
    name: "Test",
    slug: "test",
    scheme: "test",
    runtimeVersion: { policy: "fingerprint" },
    ios: { bundleIdentifier: "com.example.test", infoPlist: {} as Record<string, boolean> },
    android: { package: "com.example.test" },
  };
  function runtime(platform: "ios" | "android") {
    const output = execFileSync(
      "node",
      [cli, "runtimeversion:resolve", "--platform", platform, "--workflow", "managed"],
      { cwd: dir, encoding: "utf8" },
    );
    const { runtimeVersion } = JSON.parse(output);
    expect(runtimeVersion).toMatch(/^[0-9a-f]{40}$/);
    return runtimeVersion as string;
  }
  function runtimes() {
    writeFileSync(join(dir, "app.json"), JSON.stringify({ expo: config }));
    return { android: runtime("android"), ios: runtime("ios") };
  }
  try {
    symlinkSync(
      dirname(dirname(require.resolve("expo/package.json"))),
      join(dir, "node_modules"),
      "dir",
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "test", version: "1.0.0", dependencies: { expo: "*" } }),
    );
    const original = runtimes();
    writeFileSync(join(dir, "index.js"), "export default 42;");
    expect(runtimes()).toEqual(original);
    config.ios.infoPlist.NSSupportsLiveActivities = true;
    const plist = runtimes();
    expect(plist.android).toBe(original.android);
    expect(plist.ios).not.toBe(original.ios);
    config.scheme = "new-scheme";
    const shared = runtimes();
    expect(shared.android).not.toBe(plist.android);
    expect(shared.ios).not.toBe(plist.ios);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
