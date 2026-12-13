import { createI18n } from "@voidmix/intl/core";
import { defaultLocale, locales } from "./common.js";
import { createBindings } from "./react.js";
import { en } from "./desktop/en.js";
import { zh } from "./desktop/zh.js";

const messages = { en, "zh-CN": zh };
export const i18n = createI18n({ locales, defaultLocale, messages, fallbackLoading: "eager" });
export const { LocaleProvider, useLanguageSelect, useTranslations, useLocale, getClientLocale } =
  createBindings(i18n, messages);
