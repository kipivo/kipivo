import { Select } from "@kipivo/ui";
import { useThemePreference } from "@kipivo/ui/hooks/document-theme";
import { useMessages } from "../shared";
import {
  appearanceThemes,
  useConsolePrefs,
  useHydrateConsolePrefs,
  type AppearanceTheme,
} from "../store/console-prefs";

export { appearanceThemes };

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
  const { t } = useMessages();
  return (
    <div className="w-40 max-w-full">
      <Select
        label={t("appearance")}
        value={theme}
        items={appearanceThemes.map((value) => ({ value, label: t(`appearance.${value}`) }))}
        onValueChange={setTheme}
      />
    </div>
  );
}
