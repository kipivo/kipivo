import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";
import { locales, type Locale } from "./index.js";
import * as web from "./web.js";

function Account() {
  const t = web.useTranslations("common");
  const { language } = web.usePreferences();
  return [language.label, language.value, t("welcome", { name: "Ada" })].join(" / ");
}

test("the web provider renders the first frame synchronously with an empty cache", () => {
  const expected: Record<Locale, string> = {
    en: "Language / en / Welcome, Ada",
    "zh-CN": "语言 / zh-CN / 欢迎，Ada",
  };
  for (const locale of locales) {
    web.i18n.clearCache();
    const account = createElement(web.LocaleProvider, { locale, children: createElement(Account) });
    assert.equal(renderToStaticMarkup(account), expected[locale]);
  }
});
