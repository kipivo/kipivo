import { useEffect } from "react";

const darkPreference = "(prefers-color-scheme: dark)";

function applyDocumentTheme(systemDark: boolean) {
  const { dataset } = document.documentElement;
  const theme = dataset.themePreference ?? (systemDark ? "dark" : undefined);
  if (theme) dataset.theme = theme;
  else delete dataset.theme;
}

export function useSystemTheme() {
  useEffect(() => {
    const preference = window.matchMedia(darkPreference);
    const sync = () => applyDocumentTheme(preference.matches);
    sync();
    preference.addEventListener("change", sync);
    return () => preference.removeEventListener("change", sync);
  }, []);
}

export function useThemePreference(theme: "light" | "dark" | "system") {
  useEffect(() => {
    const { dataset } = document.documentElement;
    if (theme === "system") delete dataset.themePreference;
    else dataset.themePreference = theme;

    const sync = () => applyDocumentTheme(window.matchMedia(darkPreference).matches);
    sync();
    return () => {
      delete dataset.themePreference;
      sync();
    };
  }, [theme]);
}
