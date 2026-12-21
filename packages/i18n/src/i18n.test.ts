import assert from "node:assert/strict";
import { assertCatalogsMatch } from "@voidmix/intl/audit";
import { test } from "vitest";
import { desktopErrorKey, i18n as desktop } from "./desktop.ts";
import { defaultLocale, storageKey } from "./index.ts";
import { resolveLocale } from "./server.ts";
import { i18n as web } from "./web.ts";

test("desktop accepts legacy and regional preferences and ignores broken tags", () => {
  assert.equal(desktop.matchLocale("zh"), "zh-CN");
  assert.equal(desktop.matchLocale("zh-Hans-CN"), "zh-CN");
  assert.equal(desktop.matchLocale("en-GB"), "en");
  assert.equal(desktop.matchLocale("en-US%"), undefined);
});

test("each app loads only its own complete, matching bilingual catalogs", async () => {
  assert.deepEqual(web.namespaceNames, ["shared", "common"]);
  assert.deepEqual(desktop.namespaceNames, ["shared", "app"]);
  await Promise.all([assertCatalogsMatch(web), assertCatalogsMatch(desktop)]);
});

test("web translations interpolate names and isolate concurrent languages", async () => {
  const name = "Ada {team} <A>";
  const titles = await Promise.all(
    (["zh-CN", "en", "zh-CN"] as const).map((locale) =>
      web.translate(locale, "common", "welcome", { name }),
    ),
  );
  assert.deepEqual(titles, [`欢迎，${name}`, `Welcome, ${name}`, `欢迎，${name}`]);
});

test("desktop translates errors synchronously without displaying private native error details", () => {
  assert.equal(desktop.isLoaded("en", "app"), true);
  assert.equal(desktop.isLoaded("zh-CN", "app"), true);
  const t = desktop.createTranslator("zh-CN", "app", {});
  assert.equal(t(desktopErrorKey("STOPPED")), "已停止。");
  assert.match(t(desktopErrorKey("CODEX_UNAVAILABLE")), /检查桌面端配置/);
  for (const locale of ["en", "zh-CN"] as const) {
    const translate = desktop.createTranslator(locale, "app", {});
    for (const code of [
      "CODEX_UNAVAILABLE",
      "PI_UNAVAILABLE",
      "ACP_UNAVAILABLE",
      "ACCESS_REQUIRED",
      "HISTORY_REQUIRED",
      "CONTEXT_TOO_LONG",
    ]) {
      const message = translate(desktopErrorKey(code));
      assert.doesNotMatch(message, /\b(?:Codex|Pi|ACP)\b|KIPIVO_/i);
      assert.notEqual(message, translate("errors.INTERRUPTED"));
    }
  }
  for (const cause of [null, "path/to/private/file", new Error(), "constructor", "__proto__"]) {
    assert.equal(t(desktopErrorKey(cause)), t("errors.INTERRUPTED"));
    assert.equal(t(desktopErrorKey(cause, "STOP_FAILED")), t("errors.STOP_FAILED"));
  }
});

function request(cookie: string, languages: string) {
  return resolveLocale(
    new Request("https://example.test/", {
      headers: { cookie, "accept-language": languages },
    }),
  );
}

test("the locale cookie takes precedence over language weights with a safe default", () => {
  assert.deepEqual(request(`${storageKey}=zh-CN`, "en-US"), {
    locale: "zh-CN",
    source: "cookie",
    dir: "ltr",
    vary: "Cookie, Accept-Language",
  });
  const header = request(`${storageKey}=invalid`, "en;q=0.4,zh-CN;q=0.9");
  assert.equal(header.locale, "zh-CN");
  assert.equal(header.source, "header");
  assert.equal(request("", "fr-FR, zh-CN;q=0").locale, defaultLocale);
  assert.equal(request("", "").source, "default");
});

test("a damaged locale cookie cannot override the browser's preferred language", () => {
  const resolved = request(`${storageKey}=en-US%`, "zh-CN");
  assert.equal(resolved.locale, "zh-CN");
  assert.equal(resolved.source, "header");
});

test("a wildcard can select Chinese when the browser excludes English", () => {
  const resolved = request("", "en;q=0, *");
  assert.equal(resolved.locale, "zh-CN");
  assert.equal(resolved.source, "header");
});
