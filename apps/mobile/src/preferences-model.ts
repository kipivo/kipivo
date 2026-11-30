export type ThemePreference = "system" | "dark" | "light";
export type LanguagePreference = "system" | "en" | "zh";

export type Preferences = {
  theme: ThemePreference;
  language: LanguagePreference;
  haptics: boolean;
  onboardingSeen: boolean;
};

export const defaultPreferences: Preferences = {
  theme: "system",
  language: "system",
  haptics: true,
  onboardingSeen: false,
};

export function readPreferences(value: string | null): Preferences {
  if (!value) return defaultPreferences;
  try {
    const parsed = JSON.parse(value);
    return {
      theme: parsed?.theme === "dark" || parsed?.theme === "light" ? parsed.theme : "system",
      language: parsed?.language === "en" || parsed?.language === "zh" ? parsed.language : "system",
      haptics: typeof parsed?.haptics === "boolean" ? parsed.haptics : true,
      onboardingSeen: parsed?.onboardingSeen === true,
    };
  } catch {
    return defaultPreferences;
  }
}

export function resolveDarkTheme(preference: ThemePreference, system: string | null | undefined) {
  return preference === "system" ? system === "dark" : preference === "dark";
}

export const onboardingSteps = 3;

// The step is null when the guide is closed. Replay opens at the beginning.
export function onboardingStep(step: number | null, action: "open" | "next" | "skip") {
  if (action === "open") return 0;
  if (action === "skip" || step === null || step + 1 >= onboardingSteps) return null;
  return step + 1;
}

export function shouldShowOnboarding(preferences: Preferences, loaded: boolean) {
  return loaded && !preferences.onboardingSeen;
}
