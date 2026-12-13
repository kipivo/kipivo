import {
  type I18nInstance,
  createReactI18n,
  detectClientLocale,
  type MessageTree,
} from "@voidmix/intl";
import { useMemo, type ReactNode } from "react";
import { common, locales, storageKey, type Locale } from "./common.js";

const labels: Record<Locale, string> = { en: "English", "zh-CN": "简体中文" };

export function createBindings<const Base extends MessageTree>(
  i18n: I18nInstance<Locale, { default: Base }>,
  messages: Record<Locale, MessageTree>,
) {
  const { I18nProvider, useLocale, useTranslations } = createReactI18n(i18n);

  const fallback = { en: { default: messages.en } };
  function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
    // Only the locale crosses the SSR boundary. Each app ships its own static catalogs.
    const initial = useMemo(() => ({ default: messages[locale] }), [locale]);
    return (
      <I18nProvider
        i18n={i18n}
        initialLocale={locale}
        initialMessages={initial}
        initialFallbackMessages={fallback}
        storageKey={storageKey}
      >
        {children}
      </I18nProvider>
    );
  }

  function useLanguageSelect() {
    const { locale, setLocale } = useLocale();
    return {
      "aria-label": common[locale].language,
      value: locale,
      options: locales.map((item) => ({ value: item, label: labels[item] })),
      onChange(next: string) {
        if (i18n.isLocale(next)) void setLocale(next);
      },
    };
  }
  return {
    LocaleProvider,
    useLanguageSelect,
    useTranslations,
    useLocale,
    getClientLocale: () => detectClientLocale(i18n, { storageKey }),
  };
}
