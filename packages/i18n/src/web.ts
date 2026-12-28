import { createI18n, createReactI18n, defineLocale } from "@voidmix/intl";
import { createElement, type ReactNode } from "react";
import { catalogOptions, shared } from "./catalog.js";
import { storageKey, type Locale } from "./index.js";
import en from "./messages/en/common.json" with { type: "json" };
import zh from "./messages/zh-CN/common.json" with { type: "json" };
import { preferences } from "./preferences.js";

export type AccountError = keyof typeof en.error;
export type ValidationError = keyof typeof en.validation;

const common = { en, "zh-CN": defineLocale<typeof en>()(zh) };
export const i18n = createI18n({ ...catalogOptions, namespaces: { shared, common } });

const { I18nProvider, useI18n, useLocale, useTranslations } = createReactI18n(i18n);
export { useLocale, useTranslations };

export function usePreferences() {
  return preferences(useI18n("shared"));
}

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return createElement(I18nProvider, {
    i18n,
    initialLocale: locale,
    storage: "both",
    storageKey,
    reconcileCookie: true,
    syncDocument: false,
    children,
  });
}
