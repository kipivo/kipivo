import { localeForLanguageTag, useSetLocale, type Locale } from "@kipivo/i18n";
import { isLocale } from "@kipivo/i18n/runtime";
import { useEffect } from "react";

const storageKey = "kipivo.locale";

export function saveLocale(locale: Locale) {
  try {
    localStorage.setItem(storageKey, locale);
  } catch {
    // The language remains available in memory if this WebView disables storage.
  }
}

export function useInitializeLocale() {
  const setLocale = useSetLocale();
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(storageKey);
    } catch {
      // Use the system language when the preference cannot be read.
    }
    setLocale(isLocale(saved) ? saved : localeForLanguageTag(navigator.language));
  }, [setLocale]);
}
