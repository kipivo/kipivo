import { Platform, useColorScheme } from "react-native";
import { usePreferences } from "./preferences";
import { resolveDarkTheme } from "./preferences-model";

export function useTheme() {
  const system = useColorScheme();
  const { preferences } = usePreferences();
  const dark = resolveDarkTheme(preferences.theme, system);
  return {
    dark,
    canvas: dark ? "#0B0B0C" : "#FAF9F7",
    panel: dark ? "#131315" : "#FFFFFF",
    sunken: dark ? "#1C1B1E" : "#F2F0EC",
    ink: dark ? "#F4F3F1" : "#141312",
    muted: dark ? "#9E9A94" : "#635F5A",
    line: dark ? "#262528" : "#E6E3DE",
    accent: dark ? "#FF8466" : "#C23E1D",
    primary: dark ? "#F4F3F1" : "#141312",
    onPrimary: dark ? "#0B0B0C" : "#FFFFFF",
    positive: dark ? "#8EE0B8" : "#12563C",
    warning: dark ? "#FFCF70" : "#8A4B08",
    danger: dark ? "#FF96A8" : "#A61B34",
    badge: {
      muted: dark ? "#1C1B1E" : "#F2F0EC",
      accent: dark ? "#2E1A15" : "#FFF2ED",
      positive: dark ? "#18352A" : "#E4F4EB",
      warning: dark ? "#3B2C15" : "#FDF1D6",
      danger: dark ? "#3F1C26" : "#FCE8EC",
    },
    mono: Platform.OS === "ios" ? "Menlo" : "monospace",
  };
}
