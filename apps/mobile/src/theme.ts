import { Platform, useColorScheme } from "react-native";
import { usePreferences } from "./preferences";
import { resolveDarkTheme } from "./preferences-model";

export function useTheme() {
  const system = useColorScheme();
  const { preferences } = usePreferences();
  const dark = resolveDarkTheme(preferences.theme, system);
  return {
    dark,
    canvas: dark ? "#0A0B0E" : "#FAFAFA",
    panel: dark ? "#121418" : "#FFFFFF",
    sunken: dark ? "#181B21" : "#F4F4F5",
    ink: dark ? "#F3F4F6" : "#111318",
    muted: dark ? "#9AA3B2" : "#5C6470",
    line: dark ? "#232730" : "#E5E7EB",
    accent: dark ? "#93B5FF" : "#2563EB",
    primary: dark ? "#F3F4F6" : "#111318",
    onPrimary: dark ? "#0A0B0E" : "#FFFFFF",
    positive: dark ? "#A0E2C0" : "#12563C",
    warning: dark ? "#FFD797" : "#794509",
    danger: dark ? "#FFB2B9" : "#982B36",
    badge: {
      muted: dark ? "#181B21" : "#F4F4F5",
      accent: dark ? "#1C2D4A" : "#EBF1FF",
      positive: dark ? "#203E34" : "#E4F4EB",
      warning: dark ? "#493820" : "#FBEFD7",
      danger: dark ? "#4D2C35" : "#FCE9EB",
    },
    mono: Platform.OS === "ios" ? "Menlo" : "monospace",
  };
}
