// Exercise the installed EXE on a disposable Windows runner, outside the checkout.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "win32");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.arch, "x64");
const bundle = resolve(import.meta.dirname, "../../src-tauri/target/release/bundle/nsis");
const files = readdirSync(bundle).filter((name) => name.endsWith("-setup.exe"));
assert.equal(files.length, 1, "Expected one NSIS setup executable");
const installer = join(bundle, files[0]);
const home = join(process.env.LOCALAPPDATA, "Kipivo");
assert.ok(!existsSync(home), "Use a clean runner without a prior Kipivo installation");
const temp = mkdtempSync(join(process.env.RUNNER_TEMP, "kipivo-"));
const profile = mkdtempSync(join(process.env.LOCALAPPDATA, "KipivoWebViewTest-"));
const output = resolve("windows-results");
mkdirSync(output, { recursive: true });
const steps = [];
function record(step) {
  steps.push(step);
  console.log("PASS", step);
  writeFileSync(
    join(output, "checks.json"),
    JSON.stringify(
      { commit: process.env.GITHUB_SHA, installer: basename(installer), steps },
      null,
      2,
    ),
  );
}
const execute = (file, args) =>
  execFileSync(file, args, { cwd: temp, timeout: 120000, encoding: "utf8", windowsHide: true });

async function openDesktop(exe) {
  const child = spawn(exe, [], {
    cwd: temp,
    stdio: "ignore",
    env: {
      ...process.env,
      KIPIVO_STATE_DIR: join(temp, "state"),
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--force-renderer-accessibility --disable-gpu",
    },
  });
  await once(child, "spawn");
  return child;
}

let app;
try {
  execute(installer, ["/S"]);
  const exe = join(home, "kipivo-desktop.exe");
  for (const file of [
    exe,
    join(home, "node.exe"),
    join(home, "kipivod.exe"),
    join(home, "cli/dist/index.js"),
    join(home, "uninstall.exe"),
  ])
    assert.ok(existsSync(file), "Missing installed file " + basename(file));
  assert.match(execute(join(home, "node.exe"), ["--version"]), /^v24\./);
  assert.match(
    execute(join(home, "node.exe"), [join(home, "cli/dist/index.js"), "--help"]),
    /Usage: kipivo/,
  );
  record("NSIS silent install and bundled Node, CLI and Runner");
  app = await openDesktop(exe);
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-File",
      join(import.meta.dirname, "window.ps1"),
      "-ProcessId",
      String(app.pid),
      "-OutputDir",
      output,
    ],
    { cwd: temp, stdio: "inherit", timeout: 120000 },
  );
  record("Installed GUI: English sign-in, registration, Chinese locale and return to sign-in");
} finally {
  if (app && app.exitCode === null) {
    const exited = once(app, "exit");
    app.kill();
    await exited;
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  const uninstall = join(home, "uninstall.exe");
  if (existsSync(uninstall)) {
    execute(uninstall, ["/S"]);
    for (let i = 0; i < 100 && existsSync(join(home, "kipivo-desktop.exe")); i++) await delay(300);
    assert.ok(
      !existsSync(join(home, "kipivo-desktop.exe")),
      "Uninstall left the executable behind",
    );
    record("NSIS silent uninstall");
  }
}
const hash = createHash("sha256");
for await (const chunk of createReadStream(installer)) hash.update(chunk);
writeFileSync(installer + ".sha256", hash.digest("hex") + "  " + basename(installer) + "\n");
