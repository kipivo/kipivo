import { Platform, PlatformColor, useColorScheme } from "react-native";

export function useTheme() {
  const dark = useColorScheme() === "dark";
  const ios = Platform.OS === "ios";
  return {
    dark,
    canvas: ios ? PlatformColor("systemGroupedBackground") : dark ? "#151b23" : "#edf0f4",
    panel: ios ? PlatformColor("secondarySystemGroupedBackground") : dark ? "#1b2430" : "#fff",
    ink: ios ? PlatformColor("label") : dark ? "#e9eff6" : "#192432",
    muted: ios ? PlatformColor("secondaryLabel") : dark ? "#b0bed0" : "#4d5e71",
    line: ios ? PlatformColor("separator") : dark ? "#3b4a5c" : "#d4dce5",
    accent: dark ? "#9bc3ff" : "#174e9d",
    onAccent: dark ? "#112642" : "#fff",
    positive: dark ? "#a0e2c0" : "#12563c",
    warning: dark ? "#ffd797" : "#794509",
    danger: dark ? "#ffb2b9" : "#982b36",
    mono: ios ? "Menlo" : "monospace",
  };
}
