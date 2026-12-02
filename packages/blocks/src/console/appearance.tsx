import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Select } from "@kipivo/ui";
import { useThemePreference } from "@kipivo/ui/hooks/document-theme";
import {
  appearanceThemes,
  useConsolePrefs,
  useHydrateConsolePrefs,
  type AppearanceTheme,
} from "../store/console-prefs";

export { appearanceThemes };
export const appearanceLabels = {
  system: m.appearanceSystem,
  light: m.appearanceLight,
  dark: m.appearanceDark,
} satisfies Record<AppearanceTheme, typeof m.appearanceSystem>;

export function saveTheme(theme: AppearanceTheme) {
  useConsolePrefs.getState().setTheme(theme);
}

export function useAppearanceTheme() {
  useHydrateConsolePrefs();
  return useConsolePrefs((state) => state.theme);
}

export function useConsoleAppearance() {
  useThemePreference(useAppearanceTheme());
}

export function AppearanceSelect() {
  const theme = useAppearanceTheme();
  const setTheme = useConsolePrefs((state) => state.setTheme);
  const { t } = useLocale();
  return (
    <div className="w-40 max-w-full">
      <Select
        label={t(m.appearance)}
        value={theme}
        items={appearanceThemes.map((value) => ({
          value,
          label: t(appearanceLabels[value]),
        }))}
        onValueChange={setTheme}
      />
    </div>
  );
}
