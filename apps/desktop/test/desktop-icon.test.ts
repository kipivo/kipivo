import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  buildTauriCliArgs,
  desktopIconRelativePath,
  resolveDesktopIconChannel,
} from "../desktop-icon";

describe("desktop icon channel resolution", () => {
  test("selects dev for debug builds regardless of version", () => {
    expect(resolveDesktopIconChannel({ debug: true, version: "0.1.0" })).toBe("dev");
    expect(resolveDesktopIconChannel({ debug: true, version: "0.0.1-alpha.1" })).toBe("dev");
  });

  test("selects beta for prerelease release builds", () => {
    expect(resolveDesktopIconChannel({ debug: false, version: "0.0.1-alpha.1" })).toBe("beta");
    expect(resolveDesktopIconChannel({ debug: false, version: "0.2.0-beta.3" })).toBe("beta");
    expect(resolveDesktopIconChannel({ debug: false, version: "1.0.0-rc.1" })).toBe("beta");
  });

  test("selects release for stable release builds", () => {
    expect(resolveDesktopIconChannel({ debug: false, version: "0.1.0" })).toBe("release");
    expect(resolveDesktopIconChannel({ debug: false, version: "1.0.0" })).toBe("release");
  });

  test("honors explicit override channel", () => {
    expect(
      resolveDesktopIconChannel({ debug: false, version: "0.1.0", overrideChannel: "beta" }),
    ).toBe("beta");
    expect(
      resolveDesktopIconChannel({
        debug: true,
        version: "0.0.1-alpha.1",
        overrideChannel: "release",
      }),
    ).toBe("release");
  });
});

describe("tauri CLI icon config injection", () => {
  const defaultIcons = ["icons/icon.png"];

  test("injects dev PNG for tauri dev and generated dev icon set for debug builds", () => {
    expect(buildTauriCliArgs(["dev"], { version: "0.1.0", bundleIcons: defaultIcons })).toEqual([
      "dev",
      "--config",
      '{"bundle":{"icon":["icons/icon-dev.png"]}}',
    ]);

    expect(
      buildTauriCliArgs(["build", "--debug", "--bundles", "app"], {
        version: "0.1.0",
        bundleIcons: defaultIcons,
      }),
    ).toEqual([
      "build",
      "--config",
      '{"bundle":{"icon":["target/icons/dev/icon.png","target/icons/dev/icon.icns","target/icons/dev/icon.ico"]}}',
      "--debug",
      "--bundles",
      "app",
    ]);
  });

  test("injects generated beta icon set for prerelease builds", () => {
    expect(
      buildTauriCliArgs(["build", "--bundles", "app"], {
        version: "0.0.1-alpha.1",
        bundleIcons: defaultIcons,
      }),
    ).toEqual([
      "build",
      "--config",
      '{"bundle":{"icon":["target/icons/beta/icon.png","target/icons/beta/icon.icns","target/icons/beta/icon.ico"]}}',
      "--bundles",
      "app",
    ]);
  });

  test("injects generated release icon set for local stable release builds", () => {
    expect(
      buildTauriCliArgs(["build", "--bundles", "app"], {
        version: "0.1.0",
        bundleIcons: defaultIcons,
      }),
    ).toEqual([
      "build",
      "--config",
      '{"bundle":{"icon":["target/icons/release/icon.png","target/icons/release/icon.icns","target/icons/release/icon.ico"]}}',
      "--bundles",
      "app",
    ]);
  });

  test("leaves CI builds with prepared icns/ico icons untouched", () => {
    expect(
      buildTauriCliArgs(["build", "--bundles", "app,dmg"], {
        version: "0.0.1-alpha.1",
        bundleIcons: ["icons/icon.png", "icons/icon.icns", "icons/icon.ico"],
      }),
    ).toEqual(["build", "--bundles", "app,dmg"]);
  });

  test("leaves non-build subcommands, help flags, and cargo passthrough flags intact", () => {
    expect(
      buildTauriCliArgs(["icon", "src-tauri/icons/icon.png"], {
        version: "0.0.1-alpha.1",
        bundleIcons: defaultIcons,
      }),
    ).toEqual(["icon", "src-tauri/icons/icon.png"]);

    expect(
      buildTauriCliArgs(["build", "--help"], {
        version: "0.0.1-alpha.1",
        bundleIcons: defaultIcons,
      }),
    ).toEqual(["build", "--help"]);

    expect(
      buildTauriCliArgs(["build", "--", "--debug"], {
        version: "0.1.0",
        bundleIcons: defaultIcons,
      }),
    ).toEqual([
      "build",
      "--config",
      '{"bundle":{"icon":["target/icons/release/icon.png","target/icons/release/icon.icns","target/icons/release/icon.ico"]}}',
      "--",
      "--debug",
    ]);
  });

  test("all channel icon assets exist on disk", async () => {
    for (const channel of ["dev", "beta", "release"] as const) {
      const iconPath = join(import.meta.dir, "../src-tauri", desktopIconRelativePath(channel));
      expect(await Bun.file(iconPath).exists()).toBe(true);
    }
  });
});
