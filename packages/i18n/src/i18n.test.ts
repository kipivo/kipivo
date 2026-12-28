import assert from "node:assert/strict";
import { assertCatalogsMatch } from "@voidmix/intl/audit";
import { test } from "vitest";
import { defaultLocale, storageKey } from "./index.js";
import { resolveLocale } from "./server.js";
import { i18n as web } from "./web.js";

test("web loads only complete, matching bilingual catalogs", async () => {
  assert.deepEqual(web.namespaceNames, ["shared", "common"]);
  await assertCatalogsMatch(web);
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
