import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { ThemePicker, type Theme } from "@kipivo/ui";
import { Desktop } from "../../mygo.gen";
import { THEME_SELECTED, applyDocumentTheme, readStoredTheme, writeStoredTheme } from "../../theme";

export function DesktopThemePicker() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());

  useEffect(() => {
    applyDocumentTheme(theme);
  }, [theme]);

  function handleChange(next: Theme) {
    setTheme(next);
    applyDocumentTheme(next);
    writeStoredTheme(next);
    if (isMyGo()) {
      void Desktop.setTheme(next).catch(() => {});
    }
  }

  useEffect(() => {
    const onSelect = (event: Event) => handleChange((event as CustomEvent<Theme>).detail);
    window.addEventListener(THEME_SELECTED, onSelect);
    return () => window.removeEventListener(THEME_SELECTED, onSelect);
  }, []);

  return <ThemePicker value={theme} onChange={handleChange} />;
}
