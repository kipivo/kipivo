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
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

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
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  // Enable CDP only on the test child. No debugging switches ship in the installer.
  const child = spawn(exe, [], {
    cwd: temp,
    stdio: "ignore",
    env: {
      ...process.env,
      KIPIVO_STATE_DIR: join(temp, "state"),
      WEBVIEW2_USER_DATA_FOLDER: join(temp, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
  });
  await once(child, "spawn");
  return { child, endpoint: `http://127.0.0.1:${port}` };
}

async function attach({ child, endpoint }) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw Error("Kipivo exited before WebView2 initialized: " + child.exitCode);
    const targets = await fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(1500) })
      .then((r) => r.json())
      .catch(() => []);
    if (targets.some((t) => t.type === "page" && /^https?:\/\/tauri\.localhost\//.test(t.url))) {
      return chromium.connectOverCDP(endpoint, { timeout: 15000 });
    }
    await delay(300);
  }
  throw Error("Packaged tauri.localhost page did not start in WebView2");
}

async function verifyWindow(page) {
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const email = page.locator("form input[type=email]");
  await email.waitFor();
  const ipc = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("kipivo_shortcut_available"),
  );
  assert.equal(typeof ipc, "boolean");
  record("Installed window rendered and answered Tauri IPC");
  const language = page.locator("select").filter({ has: page.locator('option[value="zh-CN"]') });
  await language.selectOption("en");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Sign Up").waitFor();
  await page.locator('input[autocomplete="current-password"]').waitFor();
  await page.screenshot({ path: join(output, "sign-in.png"), fullPage: true });
  record("English sign-in");
  await button("Sign Up").click();
  await page.locator("input[autocomplete=name]").fill("CI Tester");
  await email.fill("desktop@example.test");
  const password = page.locator('input[autocomplete="new-password"]');
  await password.waitFor();
  assert.equal(await password.getAttribute("minlength"), "10");
  assert.equal(await password.evaluate((input) => input.validity.valueMissing), true);
  await language.selectOption("zh-CN");
  await button("登录").waitFor();
  assert.equal(await email.inputValue(), "desktop@example.test");
  await page.screenshot({ path: join(output, "sign-up-zh.png"), fullPage: true });
  record("Registration, required fields and language switch");
  await button("登录").click();
  await page.locator('input[autocomplete="current-password"]').waitFor();
  assert.equal(await page.locator("input[autocomplete=name]").count(), 0);
  assert.deepEqual(errors, []);
  record("Return to sign-in without submitting credentials");
}

let app, browser, page;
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
  browser = await attach(app);
  page = browser
    .contexts()
    .flatMap((ctx) => ctx.pages())
    .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url()));
  assert.ok(page, "Missing packaged WebView2 page");
  await verifyWindow(page);
} catch (error) {
  if (page)
    await page.screenshot({ path: join(output, "failure.png"), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (app && app.child.exitCode === null) {
    const exited = once(app.child, "exit");
    app.child.kill();
    await exited;
  }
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
