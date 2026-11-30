import { useEffect, useSyncExternalStore } from "react";
import { useMessages } from "../shared";
import { control, SettingsField } from "./settings-field";

const storageKey = "kipivo.appearance";
const changeEvent = "kipivo:appearance";
type Theme = "system" | "light" | "dark";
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
      <SettingsField label={t("appearance")}>
        {(id) => (
          <select
            id={id}
            className={control}
            value={theme}
            onChange={(event) => saveTheme(themeValue(event.currentTarget.value))}
          >
            <option value="system">{t("appearance.system")}</option>
            <option value="light">{t("appearance.light")}</option>
            <option value="dark">{t("appearance.dark")}</option>
          </select>
        )}
      </SettingsField>
    </div>
  );
}
