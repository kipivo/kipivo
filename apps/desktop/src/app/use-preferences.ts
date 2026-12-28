import { useState, useEffect } from "react";
import type { UserSettings } from "../bindings.gen.js";
import {
  labels,
  localeFor,
  preferred,
  savePreference,
  type Locale,
  type Theme,
} from "../i18n/index.js";

export type LocalePreference = "system" | Locale;

function normalizeLocalePref(value: string | null | undefined): LocalePreference {
  return value === "en" || value === "zh-CN" ? value : "system";
}

function normalizeThemePref(value: string | null | undefined): Theme {
  return value === "dark" || value === "light" ? value : "system";
}

export function usePreferences(hostSettings?: UserSettings) {
  const [localePref, setLocalePref] = useState<LocalePreference>(() =>
    normalizeLocalePref(preferred("locale")),
  );
  const [theme, setThemePref] = useState<Theme>(() => normalizeThemePref(preferred("theme")));

  useEffect(() => {
    if (!hostSettings) return;
    setLocalePref(normalizeLocalePref(hostSettings.locale));
    setThemePref(normalizeThemePref(hostSettings.theme));
  }, [hostSettings?.locale, hostSettings?.theme, hostSettings?.updatedAt]);

  const locale: Locale = localeFor(localePref === "system" ? null : localePref, navigator.language);

  useEffect(() => {
    document.documentElement.lang = locale;
    savePreference("locale", localePref);
  }, [locale, localePref]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    savePreference("theme", theme);
  }, [theme]);

  return {
    locale,
    localePref,
    theme,
    setLanguage: (next: LocalePreference) => setLocalePref(next),
    setAppearance: (next: Theme) => setThemePref(next),
    t: labels(locale),
  };
}
