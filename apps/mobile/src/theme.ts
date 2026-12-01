import { Platform, useColorScheme } from "react-native";
import { usePreferences } from "./preferences";
import { resolveDarkTheme } from "./preferences-model";

export function useTheme() {
  const system = useColorScheme();
  const { preferences } = usePreferences();
  const dark = resolveDarkTheme(preferences.theme, system);
  return {
    dark,
    canvas: dark ? "#0E0D0D" : "#FAF9F7",
    panel: dark ? "#171514" : "#FFFFFF",
    sunken: dark ? "#24201E" : "#F2EFEB",
    ink: dark ? "#F6F0EB" : "#211B18",
    muted: dark ? "#B0A59C" : "#655D56",
    line: dark ? "#342C28" : "#E5DED6",
    accent: dark ? "#FF9B81" : "#A52F15",
    primary: dark ? "#F2E7DF" : "#2B211C",
    onPrimary: dark ? "#241B17" : "#FFFAF7",
    info: dark ? "#9CCAF1" : "#235D91",
    positive: dark ? "#8EE0B8" : "#12563C",
    warning: dark ? "#FFCF70" : "#834408",
    danger: dark ? "#FF96A8" : "#A61B34",
    badge: {
      muted: dark ? "#24201E" : "#F2EFEB",
      accent: dark ? "#3B2721" : "#FBEBE4",
      info: dark ? "#1B3040" : "#E7F1FB",
      positive: dark ? "#18352A" : "#E4F4EB",
      warning: dark ? "#3B2C15" : "#FDF1D6",
      danger: dark ? "#2E2224" : "#F5E3E6",
    },
    mono: Platform.OS === "ios" ? "Menlo" : "monospace",
  };
}
