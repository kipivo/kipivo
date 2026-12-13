export const tokens = {
  color: {
    // Aligned with Voidmix UI default warm-stone + ember palette (dark baseline)
    bgCanvas: "#141416",
    bgSurface: "#1d1d21",
    bgElevated: "#26262c",
    borderSubtle: "#2f2f37",
    borderStrong: "#4f4f5b",
    textPrimary: "#f5f5f6",
    textSecondary: "#a1a1aa",
    textMuted: "#71717a",
    accent: "#ea580c",
    accentHover: "#fb923c",
    success: "#4ade80",
    warning: "#fbbf24",
    danger: "#f87171",
  },
  light: {
    bgCanvas: "#ffffff",
    bgSurface: "#f8f7f5",
    bgElevated: "#f4f2ef",
    borderSubtle: "#e7e5e2",
    borderStrong: "#cbc7c1",
    textPrimary: "#18181b",
    textSecondary: "#5f5e5c",
    textMuted: "#71717a",
    accent: "#ea580c",
    accentSoft: "#fff1eb",
    accentForeground: "#c2410c",
  },
  radius: {
    sm: "6px",
    md: "8px",
    lg: "14px",
  },
  font: {
    sans: 'Geist, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    mono: '"IBM Plex Mono", "SFMono-Regular", ui-monospace, monospace',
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
