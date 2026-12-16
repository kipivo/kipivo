import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import protocol from "../internal/piworker/protocol.json";

// Exercise the signed helper without a system Bun, provider or account.
function verifyWorker(helper: string) {
  const frames = [
    { type: "policy", op: "ready", args: {} },
    {
      type: "run",
      limit: 1,
      provider: "test",
      model: "fixture",
      window: 1024,
      output: 32,
      instructions: "",
      messages: [{ role: "user", content: "test" }],
      tools: [],
    },
    { type: "turn", step: 1, reason: "stop", text: "ok", calls: [] },
  ];
  const input = frames
    .map((frame, i) => JSON.stringify({ ...frame, protocol: protocol.version, seq: i + 1 }) + "\n")
    .join("");
  const output = execFileSync(helper, [], {
    input,
    encoding: "utf8",
    timeout: 20000,
    env: { LANG: "en_US.UTF-8" },
  });
  const lines = output.trimEnd().split("\n");
  const expected = ["decision", "model", "complete"];
  if (lines.length !== expected.length || !output.endsWith("\n"))
    throw Error("Incomplete Pi smoke test");
  for (const [i, line] of lines.entries()) {
    const frame = JSON.parse(line);
    if (
      frame.protocol !== protocol.version ||
      frame.seq !== i + 1 ||
      frame.type !== expected[i] ||
      (i === 0 ? frame.value !== true : frame.step !== 1)
    )
      throw Error("Invalid Pi smoke test result");
  }
}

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
