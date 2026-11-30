import { localeForLanguageTag, useSetLocale } from "@kipivo/i18n";
import { useLocales } from "expo-localization";
import * as SecureStore from "expo-secure-store";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Appearance } from "react-native";
import { defaultPreferences, readPreferences, type Preferences } from "./preferences-model";

const key = "kipivo.mobile.preferences";
const Context = createContext<{
  preferences: Preferences;
  loaded: boolean;
  saveFailed: boolean;
  update: (changes: Partial<Preferences>) => void;
}>({
  preferences: defaultPreferences,
  loaded: false,
  saveFailed: false,
  update() {},
});

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [loaded, setLoaded] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const latest = useRef(preferences);
  const writes = useRef(Promise.resolve());
  const setLocale = useSetLocale();
  const systemLocale = localeForLanguageTag(useLocales()[0]?.languageTag);

  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(key)
      .catch(() => null)
      .then((value) => {
        if (!active) return;
        latest.current = readPreferences(value);
        setPreferences(latest.current);
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setLocale(preferences.language === "system" ? systemLocale : preferences.language);
  }, [preferences.language, systemLocale, setLocale]);

  useEffect(() => {
    Appearance.setColorScheme(preferences.theme === "system" ? "auto" : preferences.theme);
  }, [preferences.theme]);

  function update(changes: Partial<Preferences>) {
    const next = { ...latest.current, ...changes };
    latest.current = next;
    setPreferences(next);
    setSaveFailed(false);
    writes.current = writes.current
      .then(() => SecureStore.setItemAsync(key, JSON.stringify(next)))
      .catch(() => {
        if (latest.current === next) setSaveFailed(true);
      });
  }

  return (
    <Context.Provider value={{ preferences, loaded, saveFailed, update }}>
      {children}
    </Context.Provider>
  );
}

export const usePreferences = () => useContext(Context);
