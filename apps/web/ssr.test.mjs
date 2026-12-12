import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ssr_exports as ssr } from "./.output/server/_ssr/ssr.mjs";

test("web Nitro SSR bundle references existing CSS assets", () => {
  assert.ok(fs.existsSync(".output/server/index.mjs"));
  const ssrDir = ".output/server/_ssr";
  for (const file of fs.readdirSync(ssrDir)) {
    if (!file.endsWith(".mjs")) continue;
    const source = fs.readFileSync(`${ssrDir}/${file}`, "utf8");
    for (const [, asset] of source.matchAll(/\/assets\/(app-[A-Za-z0-9_-]+\.css)/g)) {
      assert.ok(fs.existsSync(`.output/public/assets/${asset}`), `Missing CSS asset: ${asset}`);
    }
  }
});

test("concurrent sign-in and registration requests render independent languages and fields", async () => {
  async function render(path, cookie = "") {
    const response = await ssr.default.fetch(
      new Request(`https://kipivo.com${path}`, {
        headers: { "accept-language": "zh-CN", cookie },
      }),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("vary"), /Cookie, Accept-Language/i);
    return response.text();
  }
  const [login, register, native] = await Promise.all([
    render("/sign-in", "kipivo.locale=en"),
    render("/sign-up"),
    render("/desktop-sign-in"),
  ]);
  assert.match(login, /<html lang="en"/);
  assert.match(login, /Welcome back/);
  assert.match(login, /autocomplete="current-password"/i);
  assert.doesNotMatch(login, /name="name"/);
  assert.match(register, /<html lang="zh-CN"/);
  assert.match(register, /创建账号/);
  assert.match(register, /name="name"/);
  assert.match(register, /autocomplete="new-password"/i);
  assert.match(register, /10 至 128 个字符/);
  assert.match(native, /授权 Kipivo 桌面端/);
});

test("browser bundles exclude server environment configuration", () => {
  for (const file of fs.readdirSync(".output/public/assets")) {
    if (!file.endsWith(".js")) continue;
    const source = fs.readFileSync(`.output/public/assets/${file}`, "utf8");
    assert.ok(
      !/API_UPSTREAM_URL|AUTH_SECRET|RESEND_API_KEY|GITHUB_CLIENT_SECRET/.test(source),
      file,
    );
  }
});
