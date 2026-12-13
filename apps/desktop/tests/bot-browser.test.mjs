import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { controller, website, publicAddress } from "../src-tauri/scripts/bot-browser.mjs";

test("browser approval binds exact request, profile, one use and HTTPS destination", async (t) => {
  assert.ok(publicAddress("93.184.216.34"));
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
    "192.168.2.1",
    "169.254.169.254",
  ])
    assert.equal(publicAddress(address), false);
  for (const url of [
    "file:///tmp/",
    "http://example.org",
    "https://localhost/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://tauri.localhost/",
    "https://user:pass@example.org/",
    "https://intranet.internal/",
  ])
    assert.throws(() => website(url));
  const root = mkdtempSync(path.join(os.tmpdir(), "kipivo-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bot = controller(path.join(root, "a"));
  const second = controller(path.join(root, "b"));
  const action = { action: "open", url: "https://example.org/" };
  const {
    preview: { digest },
  } = await bot.operation(action);
  await assert.rejects(second.operation({ ...action, approvalDigest: digest }));
  await assert.rejects(
    bot.operation({ ...action, url: "https://other.org", approvalDigest: digest }),
  );
  await assert.rejects(bot.operation({ ...action, approvalDigest: digest }));
  await assert.rejects(bot.operation({ action: "read" }));
});

test(
  "independent Chromium uses a private pipe, guarded DOM actions and pause",
  {
    skip: process.env.KIPIVO_BROWSER_TEST !== "1",
    timeout: 35000,
  },
  async (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "kipivo-browser-"));
    const profile = path.join(root, "isolated");
    const bot = controller(profile, {
      headless: true,
      fixture:
        '<main>Fixture</main><form action="/submit" method="post"><input name="q" value="sample"><button id="submit">Submit</button></form><input id="draft"><input type="password" id="password"><button id="save" onclick="document.querySelector(\'main\').innerText=document.querySelector(\'#draft\').value">Save</button><a href="https://other.org/">Outside</a>',
    });
    t.after(async () => {
      await bot.close();
      rmSync(root, { recursive: true, force: true });
    });
    async function apply(action, params = {}) {
      const request = { action, ...params };
      const { preview } = await bot.operation(request);
      return bot.operation({ ...request, approvalDigest: preview.digest });
    }
    await apply("open", { url: "https://example.org/" });
    const visible = await apply("read");
    assert.match(visible.text, /Fixture/);
    assert.ok(visible.controls.some((entry) => entry.selector === "#save"));
    assert.ok(!visible.controls.some((entry) => entry.selector === "#password"));
    assert.match((await apply("screenshot")).screenshotBase64, /^\/9j/);
    await assert.rejects(bot.operation({ action: "click", selector: "a" }));
    await assert.rejects(bot.operation({ action: "fill", selector: "#password", value: "denied" }));
    const submission = await bot.operation({ action: "click", selector: "#submit" });
    assert.match(submission.preview.target, /q=sample/);
    const request = { action: "fill", selector: "#draft", value: "Reviewed" };
    const approval = await bot.operation(request);
    await assert.rejects(
      bot.operation({ ...request, value: "changed", approvalDigest: approval.preview.digest }),
    );
    await apply("fill", { selector: "#draft", value: "Reviewed" });
    await apply("click", { selector: "#save" });
    assert.match((await apply("read")).text, /Reviewed/);
    assert.equal((await apply("takeover")).paused, true);
    await assert.rejects(bot.operation({ action: "read" }));
    await apply("resume");
    await apply("pause");
    await apply("close");
    assert.equal(existsSync(profile), true);
    await apply("clear");
    assert.equal(existsSync(profile), false);
  },
);
