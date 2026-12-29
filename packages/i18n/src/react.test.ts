import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";
import { locales, type Locale } from "./index.js";
import * as web from "./web.js";

function Account() {
  const t = web.useTranslations();
  const { language, theme } = web.usePreferences();
  return [
    language.label,
    language.value,
    theme.appearance,
    theme.system,
    t("common.followSystem"),
    t("welcome", { name: "Ada" }),
  ].join(" / ");
}

test("the web provider renders the first frame synchronously with an empty cache", () => {
  const expected: Record<Locale, string> = {
    en: "Language / en / Appearance / System / Follow system / Welcome, Ada",
    "zh-CN": "语言 / zh-CN / 外观 / 跟随系统 / 跟随系统 / 欢迎，Ada",
  };
  for (const locale of locales) {
    web.i18n.clearCache();
    const account = createElement(web.LocaleProvider, { locale, children: createElement(Account) });
    assert.equal(renderToStaticMarkup(account), expected[locale]);
  }
});
