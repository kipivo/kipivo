import { Platform, useColorScheme } from "react-native";
import { usePreferences } from "./preferences";
import { resolveDarkTheme } from "./preferences-model";

export function useTheme() {
  const system = useColorScheme();
  const { preferences } = usePreferences();
  const dark = resolveDarkTheme(preferences.theme, system);
  return {
    dark,
    canvas: dark ? "#0D0E10" : "#F1F3F6",
    panel: dark ? "#181A1E" : "#FFFFFF",
    sunken: dark ? "#131518" : "#E8ECF2",
    ink: dark ? "#EEF1F5" : "#192432",
    muted: dark ? "#B0BAC8" : "#4D5E71",
    line: dark ? "#262930" : "#D4DCE5",
    accent: dark ? "#9BC3FF" : "#174E9D",
    onAccent: dark ? "#112642" : "#FFFFFF",
    positive: dark ? "#A0E2C0" : "#12563C",
    warning: dark ? "#FFD797" : "#794509",
    danger: dark ? "#FFB2B9" : "#982B36",
    mono: Platform.OS === "ios" ? "Menlo" : "monospace",
  };
}
