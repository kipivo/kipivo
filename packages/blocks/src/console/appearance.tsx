import { Select } from "@kipivo/ui";
import { useEffect, useSyncExternalStore } from "react";
import { useMessages } from "../shared";

const storageKey = "kipivo.appearance";
const changeEvent = "kipivo:appearance";
export const appearanceThemes = ["system", "light", "dark"] as const;
type Theme = (typeof appearanceThemes)[number];
let transientTheme: Theme = "system";

function themeValue(value: string | null): Theme {
  return value === "light" || value === "dark" ? value : "system";
}

function readTheme() {
  try {
    return themeValue(localStorage.getItem(storageKey));
  } catch {
    return transientTheme;
  }
}

export function saveTheme(theme: Theme) {
  transientTheme = theme;
  try {
    if (theme === "system") localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, theme);
  } catch {
    // The preference still applies until this document is closed.
  }
  window.dispatchEvent(new Event(changeEvent));
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(changeEvent, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(changeEvent, listener);
  };
}

const serverTheme = (): Theme => "system";
export const useAppearanceTheme = () => useSyncExternalStore(subscribe, readTheme, serverTheme);

export function useConsoleAppearance() {
  const theme = useAppearanceTheme();
  useEffect(() => {
    const root = document.documentElement;
    if (theme !== "system") root.dataset.theme = theme;
    return () => {
      delete root.dataset.theme;
    };
  }, [theme]);
}

export function AppearanceSelect() {
  const theme = useAppearanceTheme();
  const { t } = useMessages();
  return (
    <div className="w-40 max-w-full">
      <Select
        label={t("appearance")}
        value={theme}
        items={appearanceThemes.map((value) => ({ value, label: t(`appearance.${value}`) }))}
        onValueChange={saveTheme}
      />
    </div>
  );
}
