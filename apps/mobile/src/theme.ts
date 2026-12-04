import { palette } from "@kipivo/tokens";
import { Platform, useColorScheme } from "react-native";
import { usePreferences } from "./preferences";
import { resolveDarkTheme } from "./preferences-model";

export function useTheme() {
  const system = useColorScheme();
  const { preferences } = usePreferences();
  const dark = resolveDarkTheme(preferences.theme, system);
  const colors = dark ? palette.dark : palette.light;
  return {
    dark,
    canvas: colors.background,
    panel: colors.card,
    sunken: colors.muted,
    ink: colors.foreground,
    muted: colors.mutedForeground,
    line: colors.border,
    accent: colors.accentForeground,
    primary: colors.primary,
    onPrimary: colors.primaryForeground,
    info: colors.info,
    positive: colors.success,
    warning: colors.warning,
    danger: colors.destructive,
    badge: {
      muted: colors.muted,
      accent: colors.accent,
      info: colors.infoSoft,
      positive: colors.successSoft,
      warning: colors.warningSoft,
      danger: colors.destructiveSoft,
    },
    mono: Platform.OS === "ios" ? "Menlo" : "monospace",
  };
}
