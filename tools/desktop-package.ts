import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

export function accountBuildFlags(origin: string | undefined, flags = "") {
  if (!origin) return flags;
  const url = URL.parse(origin);
  if (!url || url.protocol !== "https:" || (origin !== url.origin && origin !== url.origin + "/"))
    throw Error("KIPIVO_BUILD_ACCOUNT_URL must be a canonical HTTPS origin");
  return [flags, "-X main.packagedAccountURL=" + url.origin].filter(Boolean).join(" ");
}

export function patchNumber(version: string) {
  if (!/^0\.1\.(0|[1-9]\d*)$/.test(version)) throw Error("Expected a numeric 0.1.x version");
  const patch = Number(version.slice(4));
  if (!Number.isSafeInteger(patch)) throw Error("Invalid patch number");
  return patch;
}
export function verifyVersion(
  version: string,
  config: { version: string; identifier: string; name: string },
  previous?: string,
) {
  const patch = patchNumber(version);
  if (
    config.version !== version ||
    config.identifier !== "com.kipivo.desktop" ||
    config.name !== "Kipivo"
  )
    throw Error("Unexpected Kipivo identity or mismatched desktop versions");
  if (previous !== undefined && patch <= patchNumber(previous))
    throw Error("The new patch must be newer");
}

if (import.meta.main) {
  const dir = resolve(import.meta.dirname, "../apps/desktop");
  const read = (name: string) => JSON.parse(readFileSync(resolve(dir, name), "utf8"));
  const { version } = read("package.json");
  const config = read("mygo.json");
  verifyVersion(version, config, process.env.KIPIVO_PREVIOUS_VERSION);
  console.log("Verified Kipivo", version);
  if (process.argv.includes("--package")) {
    if (process.platform !== "darwin") throw Error("macOS is required to sign the desktop package");
    const arch = process.arch === "x64" ? "amd64" : "arm64";
    const folder = resolve(dir, "build", "darwin-" + arch);
    const app = resolve(folder, config.name + ".app");
    const plist = resolve(app, "Contents/Info.plist");
    const image = "kipivo-" + version + "-" + arch + ".dmg";
    const identity = process.env.KIPIVO_SIGNING_IDENTITY?.trim() || "-";
    execFileSync("go", ["tool", "mygo", "build", "-sign", identity, "-skip-notarize"], {
      cwd: dir,
      env: {
        ...process.env,
        MYGO_LDFLAGS: accountBuildFlags(
          process.env.KIPIVO_BUILD_ACCOUNT_URL,
          process.env.MYGO_LDFLAGS,
        ),
      },
      stdio: "inherit",
    });
    const property = (key: string) =>
      execFileSync("plutil", ["-extract", key, "raw", "-o", "-", plist], {
        encoding: "utf8",
      }).trim();
    if (
      property("CFBundleName") !== config.name ||
      property("CFBundleDisplayName") !== config.name ||
      property("CFBundleIdentifier") !== config.identifier ||
      property("CFBundleShortVersionString") !== version
    )
      throw Error("Packaged identity or version differs from the source");
    execFileSync("lipo", [
      resolve(app, "Contents/MacOS", property("CFBundleExecutable")),
      "-verify_arch",
      process.arch === "x64" ? "x86_64" : "arm64",
    ]);
    execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
    const file = resolve(folder, image);
    execFileSync("hdiutil", ["verify", file], { stdio: "inherit" });
    const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
    writeFileSync(file + ".sha256", digest + "  " + image + "\n");
    console.log(
      "Verified",
      identity === "-" ? "ad hoc" : "identity-signed",
      "app and disk image",
      image,
      digest,
    );
  }
}
