import assert from "node:assert/strict";
import test from "node:test";
import { assertCatalogsMatch } from "@voidmix/intl/audit";
import { renderToStaticMarkup } from "react-dom/server";
import { i18n, createTranslator, authErrorKey, type Locale } from "./index.js";
import { resolveLocale } from "./server.js";
import * as web from "./web.js";
import * as desktop from "./desktop.js";

test("catalogs agree on keys, ICU syntax, arguments and tags", async () => {
  await assertCatalogsMatch(i18n);
  await assertCatalogsMatch(web.i18n);
  await assertCatalogsMatch(desktop.i18n);
});

test("explicit preference wins over regional language hints, with English fallback", () => {
  const request = (accept: string, cookie = "") =>
    resolveLocale(
      new Request("https://kipivo.com/sign-in", {
        headers: { "Accept-Language": accept, Cookie: cookie },
      }),
    );
  assert.equal(request("zh-CN", "kipivo.locale=en").locale, "en");
  assert.equal(request("en-US", "kipivo.locale=zh-CN").locale, "zh-CN");
  assert.equal(request("fr, zh-Hans;q=0.8, en;q=0.6", "kipivo.locale=bogus").locale, "zh-CN");
  assert.equal(request("de").locale, "en");
  assert.equal(request("zh").vary, "Cookie, Accept-Language");
});

test("headless translators can be used synchronously in both locales", () => {
  const en = createTranslator();
  const zh = createTranslator("zh-CN");
  assert.equal(zh("common.approve"), "批准");
  assert.equal(en("common.approve"), "Approve");
});

test("SSR uses the requested catalog without sharing locale across renders", () => {
  function Heading() {
    const t = web.useTranslations();
    const language = web.useLanguageSelect();
    return (
      <>
        <h1>{t("site.overview")}</h1>
        <div aria-label={language["aria-label"]}>
          {language.options.find((option) => option.value === language.value)?.label}
        </div>
      </>
    );
  }
  function render(locale: Locale) {
    return renderToStaticMarkup(
      <web.LocaleProvider locale={locale}>
        <Heading />
      </web.LocaleProvider>,
    );
  }
  const first = render("zh-CN");
  assert.match(first, /<h1>概览<\/h1>/);
  assert.match(first, /aria-label="语言">简体中文/);
  assert.match(render("en"), /<h1>Overview<\/h1>/);
  assert.equal(render("zh-CN"), first);
});

test("desktop renders plural forms and interpolates input as plain text", () => {
  function Summary() {
    const t = desktop.useTranslations();
    return (
      <>
        {t("panes.conflicts", { count: 1 })} {t("panes.conflicts", { count: 2 })}{" "}
        {t("setup.welcome", { name: "<test>" })}
      </>
    );
  }
  const render = (locale: Locale) =>
    renderToStaticMarkup(
      <desktop.LocaleProvider locale={locale}>
        <Summary />
      </desktop.LocaleProvider>,
    );
  assert.equal(render("en"), "1 conflict 2 conflicts Welcome to Kipivo, &lt;test&gt;");
  assert.equal(render("zh-CN"), "1 处冲突 2 处冲突 欢迎使用 Kipivo，&lt;test&gt;");
});

test("authentication errors use localized codes and never display server diagnostics", () => {
  const t = createTranslator("zh-CN");
  assert.equal(t(authErrorKey({ code: "INVALID_CREDENTIALS" })), "邮箱或密码不正确。");
  assert.equal(t(authErrorKey({ code: "EMAIL_EXISTS" })), "此邮箱已注册，请直接登录。");
  assert.equal(authErrorKey(new Error("private details")), "common.authErrors.failed");
  assert.equal(authErrorKey({ code: "constructor" }), "common.authErrors.failed");
});
