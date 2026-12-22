import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";
import * as desktop from "./desktop.js";
import { locales, type Locale } from "./index.js";
import * as web from "./web.js";

function Account() {
  const t = web.useTranslations("common");
  const { language } = web.usePreferences();
  return [language.label, language.value, t("welcome", { name: "Ada" })].join(" / ");
}

function Chat() {
  const t = desktop.useTranslations("app");
  const { theme } = desktop.usePreferences();
  return [theme.system, t("errors.STOPPED")].join(" / ");
}

test("both providers render their first frame synchronously with an empty cache", () => {
  const expected: Record<Locale, [string, string]> = {
    en: ["Language / en / Welcome, Ada", "System / Stopped."],
    "zh-CN": ["语言 / zh-CN / 欢迎，Ada", "跟随系统 / 已停止。"],
  };
  for (const locale of locales) {
    web.i18n.clearCache();
    desktop.i18n.clearCache();
    const account = createElement(web.LocaleProvider, { locale, children: createElement(Account) });
    const chat = createElement(desktop.LocaleProvider, { locale, children: createElement(Chat) });
    assert.equal(renderToStaticMarkup(account), expected[locale][0]);
    assert.equal(renderToStaticMarkup(chat), expected[locale][1]);
  }
});
