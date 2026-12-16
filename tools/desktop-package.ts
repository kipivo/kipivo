import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { createHash } from "node:crypto";
import { buildWorker } from "./build-pi";
import { verifyWorker } from "./verify-pi";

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

// A private MyGo project reuses the real Go main and frontend. Standard's
// resources and release directory stay untouched even if the Slim build fails.
export function slimProject(config: typeof import("../apps/desktop/mygo.json")) {
  return {
    ...config,
    main: "../..",
    out: "../slim",
    bindings: "../../" + config.bindings,
    frontendDist: "../../" + config.frontendDist,
    buildCommand: "bun run --cwd ../.. vite build",
    macos: { ...config.macos, icon: "../../" + config.macos.icon },
  };
}

function compileDesktop(dir: string, slim: boolean, identity: string) {
  const flags = process.platform === "darwin" ? ["-sign", identity, "-skip-notarize"] : [];
  const build = (project: string) =>
    execFileSync("go", ["tool", "mygo", "build", ...flags, project], {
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
  if (!slim) return build(".");
  const worker = buildWorker(["--slim"]);
  mkdirSync(resolve(dir, "build"), { recursive: true });
  const stage = mkdtempSync(resolve(dir, "build/.slim-"));
  try {
    const config = JSON.parse(readFileSync(resolve(dir, "mygo.json"), "utf8"));
    writeFileSync(resolve(stage, "mygo.json"), JSON.stringify(slimProject(config)));
    cpSync(resolve(dir, "resources"), resolve(stage, "resources"), {
      recursive: true,
      filter: (file) => basename(file) !== "pi-worker",
    });
    const helpers = resolve(stage, "resources", worker.platform, "Helpers");
    mkdirSync(helpers, { recursive: true });
    copyFileSync(worker.output, resolve(helpers, "pi-worker"));
    return build(stage);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const dir = resolve(import.meta.dirname, "../apps/desktop");
  const read = (name: string) => JSON.parse(readFileSync(resolve(dir, name), "utf8"));
  const { version } = read("package.json");
  const config = read("mygo.json");
  verifyVersion(version, config, process.env.KIPIVO_PREVIOUS_VERSION);
  console.log("Verified Kipivo", version);
  const slim = process.argv.includes("--slim");
  const packageMac = process.argv.includes("--package");
  if (packageMac && process.platform !== "darwin")
    throw Error("macOS is required to sign the desktop package");
  if (slim || packageMac) {
    const arch = process.arch === "x64" ? "amd64" : "arm64";
    const folder = resolve(dir, "build", slim ? "slim" : ".", process.platform + "-" + arch);
    const identity = process.env.KIPIVO_SIGNING_IDENTITY?.trim() || "-";
    compileDesktop(dir, slim, identity);
    if (process.platform === "linux") {
      verifyWorker(resolve(folder, "Helpers/pi-worker"));
      console.log("Verified Linux Slim helper");
      process.exit(0);
    }
    const app = resolve(folder, config.name + ".app");
    const plist = resolve(app, "Contents/Info.plist");
    const image = "kipivo-" + version + "-" + arch + ".dmg";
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
    const main = resolve(app, "Contents/MacOS", property("CFBundleExecutable"));
    const helper = resolve(app, "Contents/Resources/Helpers/pi-worker");
    for (const binary of [main, helper]) {
      execFileSync("lipo", [binary, "-verify_arch", process.arch === "x64" ? "x86_64" : "arm64"]);
    }
    execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
    execFileSync("codesign", ["--verify", "--strict", helper], { stdio: "inherit" });
    verifyWorker(helper);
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
