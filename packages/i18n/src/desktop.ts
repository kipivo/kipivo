import { createI18n, createReactI18n, defineLocale, detectClientLocale } from "@voidmix/intl";
import { createElement, type ReactNode } from "react";
import { catalogOptions, shared } from "./catalog.js";
import { storageKey, type Locale } from "./index.js";
import en from "./messages/en/app.json" with { type: "json" };
import zh from "./messages/zh-CN/app.json" with { type: "json" };
import { preferences } from "./preferences.js";

const app = { en, "zh-CN": defineLocale<typeof en>()(zh) };
export const i18n = createI18n({ ...catalogOptions, namespaces: { shared, app } });

const { I18nProvider, useI18n, useLocale, useTranslations } = createReactI18n(i18n);
export { useLocale, useTranslations };

export function usePreferences() {
  return preferences(useI18n("shared"));
}

export function LocaleProvider({
  locale,
  children,
  persist = true,
}: {
  locale: Locale;
  children: ReactNode;
  persist?: boolean;
}) {
  return createElement(I18nProvider, {
    i18n,
    initialLocale: locale,
    storage: persist ? "localStorage" : "none",
    storageKey,
    syncTabs: false,
    children,
  });
}

export function getClientLocale() {
  return detectClientLocale(i18n, { storageKey, storage: "localStorage" });
}

const { errors } = en;
export type DesktopErrorCode = keyof typeof errors;

// The host sends only public error codes. Never interpolate raw IPC errors into UI messages.
export function desktopErrorCode(
  reason: unknown,
  fallback: DesktopErrorCode = "INTERRUPTED",
): DesktopErrorCode {
  return typeof reason === "string" && Object.hasOwn(errors, reason)
    ? (reason as DesktopErrorCode)
    : fallback;
}

export function desktopErrorKey(reason: unknown, fallback: DesktopErrorCode = "INTERRUPTED") {
  return `errors.${desktopErrorCode(reason, fallback)}` as const;
}
