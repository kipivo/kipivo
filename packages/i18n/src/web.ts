import { createI18n, createReactI18n } from "@voidmix/intl";
import { createElement, type ReactNode } from "react";
import { messages } from "./catalog.js";
import { defaultLocale, locales, storageKey, type Locale } from "./index.js";
import { preferences } from "./preferences.js";

export type AccountError = keyof typeof messages.en.error;
export type ValidationError = keyof typeof messages.en.validation;

export const i18n = createI18n({ locales, defaultLocale, messages, fallbackLoading: "eager" });

const { I18nProvider, useI18n, useLocale, useTranslations } = createReactI18n(i18n);
export { useLocale, useTranslations };

export function usePreferences() {
  return preferences(useI18n());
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
