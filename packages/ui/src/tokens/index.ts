export const tokens = {
  color: {
    bgCanvas: "#0b0d11",
    bgSurface: "#12161f",
    bgElevated: "#181e2a",
    borderSubtle: "#232a38",
    borderStrong: "#344056",
    textPrimary: "#eef2f8",
    textSecondary: "#9aa6bc",
    textMuted: "#68748a",
    accent: "#4f8cff",
    accentHover: "#6ba0ff",
    success: "#2ec486",
    warning: "#f2b24c",
    danger: "#f05d6c",
  },
  radius: {
    sm: "6px",
    md: "10px",
    lg: "14px",
  },
  font: {
    sans: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif',
    mono: '"JetBrains Mono", "SFMono-Regular", ui-monospace, monospace',
  },
  space: {
    xs: "4px",
    sm: "8px",
    md: "12px",
    lg: "18px",
    xl: "28px",
  },
} as const;

export type DesignTokens = typeof tokens;
