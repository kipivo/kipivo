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

  function LanguageSelect() {
    const { locale, setLocale } = useLocale();
    return (
      <select
        aria-label={common[locale].language}
        className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
        value={locale}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (i18n.isLocale(next)) void setLocale(next);
        }}
      >
        {locales.map((item) => (
          <option key={item} value={item} lang={item}>
            {labels[item]}
          </option>
        ))}
      </select>
    );
  }
  return {
    LocaleProvider,
    LanguageSelect,
    useTranslations,
    useLocale,
    getClientLocale: () => detectClientLocale(i18n, { storageKey }),
  };
}
