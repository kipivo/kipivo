import { createI18n, defineLocale, defineMessages } from "@voidmix/intl/core";
import { common, defaultLocale, locales, type Locale } from "./common.js";
export { type AuthErrorKey, authErrorKey, defaultLocale, locales, type Locale } from "./common.js";

const en = defineMessages({
  common: common.en,
  mobile: {
    diff: "Diff",
    terminal: "PTY",
    readOnly: "Read-only (pty:read)",
    interactive: "Interactive (pty:write)",
  },
});
const zh = defineLocale<typeof en>()({
  common: common["zh-CN"],
  mobile: {
    diff: "变更",
    terminal: "终端",
    readOnly: "只读 (pty:read)",
    interactive: "可交互 (pty:write)",
  },
});
const messages = { en, "zh-CN": zh };
export const i18n = createI18n({ locales, defaultLocale, messages });

export function createTranslator(locale: Locale = defaultLocale) {
  return i18n.createTranslator(locale, "default", { default: messages[locale] }, { default: en });
}
